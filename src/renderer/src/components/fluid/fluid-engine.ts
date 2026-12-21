/**
 * 实时流体引擎（WebGL2 + GLSL ES 3.0）
 *
 * 一份完整的二维不可压流体求解器，每帧在 GPU 上跑：
 * 速度平流 → 旋度 → 涡度约束 → 散度 → 压力雅可比迭代 → 梯度减除 → 染料平流 → 圆角 SDF 合成。
 *
 * 引擎与框架无关：只依赖一个 canvas 元素、一个度量回调与一个指针目标，
 * 由 FluidButton / FluidCard 两个组件负责挂载与生命周期。
 *
 * @author xiangwei
 */

import {
    resolvePalette,
    samplePalette,
    scaleColor,
    type FluidPaletteInput,
    type FluidRgb
} from './fluid-palette'
import { DEFAULT_FLUID_QUALITY, resolveFluidLayout, type FluidQualityName } from './fluid-layout'

/* ==================== 调参常量 ==================== */

/** 单帧最大步长，防止切走标签页再回来时被一个巨大的 dt 冲爆 */
const MAX_DT = 1 / 60
/** 单帧最小步长，用于把指针位移换算成速度，避免除以极小值 */
const MIN_DT = 1 / 240
/** 速度模长上限（设备像素 / 秒） */
const MAX_SPEED = 3200
/** 指针拖拽的相对增益：1 表示流体与指针等速，越大越汹涌 */
const DRAG_GAIN = 2.6

// 高斯核半径参数，等于 (1/e 半径 ÷ 流体面高度)²，实际影响半径是它的平方根
const DRAG_RADIUS = 0.022
const BURST_CORE_RADIUS = 0.075
const BURST_SPOKE_RADIUS = 0.014
const AMBIENT_RADIUS = 0.036

// 染料强度：拖拽每帧注入，爆发一次给足，空置源按秒持续滴入。
// 这一组决定流体是「深色面上流动的亮染料」还是「一整块亮面」——调高会把按钮整体漂白，
// 与 --black-card 的深色身份冲突，卡片上的正文也会因此读不清，改动前务必先看渲染结果
const DRAG_DYE = 0.6
const BURST_DYE = 0.8
const AMBIENT_DYE_PER_SEC = 2.2
const SEED_DYE = 0.4
/** 开屏铺底的色块数 */
const SEED_BLOBS = 7

/** 空置时指针源沿路径推进的速度增益 */
const AMBIENT_SPEED_GAIN = 2.2
/** 指针正在搅动时空置源的衰减比例，避免两股输入打架 */
const AMBIENT_HOVER_DAMP = 0.25
/**
 * 指针停止移动多久之后恢复空置涌动（秒）
 *
 * 判据是「最近还在动」而不是「指针在里面」：否则鼠标只是停在卡片上不动，
 * 空置源就被一直压着，一张本该自己活着的卡片反而变安静了。
 */
const AMBIENT_SUPPRESS_SEC = 0.6
/** 取色在调色板环上的推进速度（环 / 秒） */
const HUE_DRIFT = 0.13

/** 求解器默认参数 */
const DEFAULT_CONFIG = {
    curl: 26,
    velocityDissipation: 0.25,
    dyeDissipation: 0.55,
    pressureIterations: 22
}

/**
 * 空置涌动源：沿利萨如曲线缓慢移动的虚拟指针
 *
 * ax/ay 是振幅，sx/sy 是角频率，px/py 是初相，三组初相互不相同避免同步。
 */
const AMBIENT_SOURCES = [
    { ax: 0.3, ay: 0.24, sx: 0.17, sy: 0.21, px: 0.0, py: 1.7 },
    { ax: 0.26, ay: 0.28, sx: 0.23, sy: 0.14, px: 2.3, py: 0.6 },
    { ax: 0.32, ay: 0.2, sx: 0.12, sy: 0.27, px: 4.1, py: 3.3 }
]

/* ==================== 着色器 ==================== */

/**
 * 全屏四边形顶点着色器
 *
 * 所有 pass 共用，顺带算出上下左右四个邻居的采样坐标，片元里不用再自己加减。
 */
const BASE_VERT = `#version 300 es
precision highp float;
in vec2 aPosition;
out vec2 vUv;
out vec2 vL;
out vec2 vR;
out vec2 vT;
out vec2 vB;
uniform vec2 texelSize;
void main () {
    vUv = aPosition * 0.5 + 0.5;
    vL = vUv - vec2(texelSize.x, 0.0);
    vR = vUv + vec2(texelSize.x, 0.0);
    vT = vUv + vec2(0.0, texelSize.y);
    vB = vUv - vec2(0.0, texelSize.y);
    gl_Position = vec4(aPosition, 0.0, 1.0);
}`

/** 片元着色器公共头 */
const FRAG_HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;`

/** 带衰减的乘法清空 */
const CLEAR_FRAG = `${FRAG_HEAD}
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uTexture;
uniform float value;
void main () {
    fragColor = value * texture(uTexture, vUv);
}`

/** 注入：把速度或染料以高斯核叠加到目标纹理 */
const SPLAT_FRAG = `${FRAG_HEAD}
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uTarget;
uniform float aspectRatio;
uniform vec3 color;
uniform vec2 point;
uniform float radius;
void main () {
    vec2 p = vUv - point.xy;
    // x 方向按宽高比拉伸，保证高斯核在屏幕空间是正圆
    p.x *= aspectRatio;
    vec3 splat = exp(-dot(p, p) / radius) * color;
    vec3 base = texture(uTarget, vUv).xyz;
    fragColor = vec4(base + splat, 1.0);
}`

/**
 * 手工双线性采样
 *
 * 不依赖浮点纹理的线性过滤支持，在软件光栅化后端上也能得到一致结果。
 */
const BILERP = `vec4 bilerp (sampler2D sam, vec2 uv, vec2 tsize) {
    vec2 st = uv / tsize - 0.5;
    vec2 iuv = floor(st);
    vec2 fuv = fract(st);
    vec4 a = texture(sam, (iuv + vec2(0.5, 0.5)) * tsize);
    vec4 b = texture(sam, (iuv + vec2(1.5, 0.5)) * tsize);
    vec4 c = texture(sam, (iuv + vec2(0.5, 1.5)) * tsize);
    vec4 d = texture(sam, (iuv + vec2(1.5, 1.5)) * tsize);
    return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
}`

/** 平流：沿速度场反向回溯采样。速度场与染料场分辨率可不同，故两套 texelSize */
const ADVECTION_FRAG = `${FRAG_HEAD}
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uVelocity;
uniform sampler2D uSource;
uniform vec2 texelSize;
uniform vec2 dyeTexelSize;
uniform float dt;
uniform float dissipation;
${BILERP}
void main () {
    vec2 coord = vUv - dt * bilerp(uVelocity, vUv, texelSize).xy * texelSize;
    vec4 result = bilerp(uSource, coord, dyeTexelSize);
    float decay = 1.0 + dissipation * dt;
    fragColor = result / decay;
}`

/** 旋度：速度场的 z 分量，供涡度约束使用 */
const CURL_FRAG = `${FRAG_HEAD}
in vec2 vUv;
in vec2 vL;
in vec2 vR;
in vec2 vT;
in vec2 vB;
out vec4 fragColor;
uniform sampler2D uVelocity;
void main () {
    float L = texture(uVelocity, vL).y;
    float R = texture(uVelocity, vR).y;
    float T = texture(uVelocity, vT).x;
    float B = texture(uVelocity, vB).x;
    float vorticity = R - L - T + B;
    fragColor = vec4(0.5 * vorticity, 0.0, 0.0, 1.0);
}`

/** 涡度约束：把被数值耗散抹平的小漩涡重新补回速度场，流体才不显得发糊 */
const VORTICITY_FRAG = `${FRAG_HEAD}
in vec2 vUv;
in vec2 vL;
in vec2 vR;
in vec2 vT;
in vec2 vB;
out vec4 fragColor;
uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform float curl;
uniform float dt;
void main () {
    float L = texture(uCurl, vL).x;
    float R = texture(uCurl, vR).x;
    float T = texture(uCurl, vT).x;
    float B = texture(uCurl, vB).x;
    float C = texture(uCurl, vUv).x;
    vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
    force /= length(force) + 0.0001;
    force *= curl * C;
    force.y *= -1.0;
    vec2 velocity = texture(uVelocity, vUv).xy;
    velocity += force * dt;
    velocity = min(max(velocity, -1000.0), 1000.0);
    fragColor = vec4(velocity, 0.0, 1.0);
}`

/** 散度：压力泊松方程的右端项。边界用镜像速度，保证法向分量为零 */
const DIVERGENCE_FRAG = `${FRAG_HEAD}
in vec2 vUv;
in vec2 vL;
in vec2 vR;
in vec2 vT;
in vec2 vB;
out vec4 fragColor;
uniform sampler2D uVelocity;
void main () {
    float L = texture(uVelocity, vL).x;
    float R = texture(uVelocity, vR).x;
    float T = texture(uVelocity, vT).y;
    float B = texture(uVelocity, vB).y;
    vec2 C = texture(uVelocity, vUv).xy;
    if (vL.x < 0.0) { L = -C.x; }
    if (vR.x > 1.0) { R = -C.x; }
    if (vT.y > 1.0) { T = -C.y; }
    if (vB.y < 0.0) { B = -C.y; }
    float div = 0.5 * (R - L + T - B);
    fragColor = vec4(div, 0.0, 0.0, 1.0);
}`

/** 压力泊松方程的雅可比迭代 */
const PRESSURE_FRAG = `${FRAG_HEAD}
in vec2 vUv;
in vec2 vL;
in vec2 vR;
in vec2 vT;
in vec2 vB;
out vec4 fragColor;
uniform sampler2D uPressure;
uniform sampler2D uDivergence;
void main () {
    float L = texture(uPressure, vL).x;
    float R = texture(uPressure, vR).x;
    float T = texture(uPressure, vT).x;
    float B = texture(uPressure, vB).x;
    float divergence = texture(uDivergence, vUv).x;
    float pressure = (L + R + B + T - divergence) * 0.25;
    fragColor = vec4(pressure, 0.0, 0.0, 1.0);
}`

/** 梯度减除：减去压力梯度，得到无散度速度场 */
const GRADIENT_FRAG = `${FRAG_HEAD}
in vec2 vUv;
in vec2 vL;
in vec2 vR;
in vec2 vT;
in vec2 vB;
out vec4 fragColor;
uniform sampler2D uPressure;
uniform sampler2D uVelocity;
void main () {
    float L = texture(uPressure, vL).x;
    float R = texture(uPressure, vR).x;
    float T = texture(uPressure, vT).x;
    float B = texture(uPressure, vB).x;
    vec2 velocity = texture(uVelocity, vUv).xy;
    velocity.xy -= vec2(R - L, T - B);
    fragColor = vec4(velocity, 0.0, 1.0);
}`

/**
 * 显示：染料做指数色调映射，再用圆角矩形 SDF 裁出轮廓
 *
 * uGlow 为 0 时完全不画面外辉光，alpha 只剩圆角遮罩——
 * 设计系统禁止给卡片加阴影，面外辉光本质上是阴影，故组件默认关闭。
 */
const DISPLAY_FRAG = `${FRAG_HEAD}
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uTexture;
uniform vec2 uCanvas;
uniform vec2 uButton;
uniform float uRadius;
uniform float uDpr;
uniform float uGlow;
uniform vec3 uBase;

float sdRoundedBox (vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

void main () {
    // 画布 uv 换算回流体面 uv；面外的坐标超出 0..1，靠 CLAMP_TO_EDGE 取到边缘色
    vec2 surfaceUv = (vUv * uCanvas - (uCanvas - uButton) * 0.5) / uButton;
    vec3 dye = texture(uTexture, surfaceUv).rgb;
    // 辉光用色取流体面内部三个采样点的均值。若直接用被 CLAMP_TO_EDGE 拉伸到面外的
    // 边缘像素，边缘那一列的明暗会被横向拉成可见的条纹
    vec3 glowDye = (texture(uTexture, vec2(0.28, 0.5)).rgb
                 + texture(uTexture, vec2(0.50, 0.5)).rgb
                 + texture(uTexture, vec2(0.72, 0.5)).rgb) / 3.0;

    // 指数色调映射：暗部沉入底色，亮部柔和压向白，不会硬切
    vec3 inner = vec3(1.0) - exp(-(uBase + dye * 1.5));

    vec2 p = (vUv - 0.5) * uCanvas;
    float d = sdRoundedBox(p, uButton * 0.5, uRadius);
    float inside = 1.0 - smoothstep(-1.0, 1.0, d);
    // 内侧描边：贴近轮廓 2px 内提亮，做出玻璃边缘的转折
    float rim = smoothstep(-2.5 * uDpr, -0.4 * uDpr, d) * inside;
    inner += vec3(0.085, 0.092, 0.125) * rim;

    float dOut = max(d, 0.0);
    float pad = max(min(uCanvas.x - uButton.x, uCanvas.y - uButton.y) * 0.5, 1.0);
    vec3 halo = max(vec3(1.0) - exp(-(glowDye * 2.2)), vec3(0.05, 0.14, 0.42));
    // 指数衰减永远到不了 0，再乘一道平滑截断，保证辉光在画布边界之前归零，否则边缘会露直边
    float glow = uGlow * exp(-dOut / (10.0 * uDpr)) * (1.0 - inside);
    glow *= 1.0 - smoothstep(pad * 0.4, pad * 0.9, dOut);

    fragColor = vec4(mix(halo, inner, inside), max(inside, glow));
}`

/* ==================== 对外接口 ==================== */

/** 引擎创建入参 */
export interface FluidEngineOptions {
    /** 绘制目标画布 */
    canvas: HTMLCanvasElement
    /** 度量回调：返回组件盒的 CSS 尺寸与圆角半径，每次重建尺寸时调用 */
    measure: () => { width: number; height: number; radius: number }
    /** 指针事件源。缺省为 canvas 本身；组件通常传按钮 / 卡片本体 */
    pointerTarget?: HTMLElement
    /** 调色板 */
    palette?: FluidPaletteInput
    /** 性能档位 */
    quality?: FluidQualityName
    /** 面外辉光留白（CSS 像素），0 表示画布与流体面等大 */
    halo?: number
    /** 流体面底色（线性 RGB，0~1） */
    baseColor?: FluidRgb
    /** 是否绑定指针交互 */
    interactive?: boolean
    /** 是否启用空置涌动 */
    ambient?: boolean
    /** 注入强度倍率，小于 1 更安静 */
    intensity?: number
    /** 面外辉光强度，0~1 */
    glow?: number
}

/** 引擎句柄 */
export interface FluidEngine {
    /** WebGL2 与浮点渲染目标是否可用。false 时画布不会被绘制 */
    readonly ok: boolean
    /** 启动渲染循环 */
    start(): void
    /** 停止渲染循环 */
    stop(): void
    /** 重新度量并重建全部纹理 */
    resize(): void
    /** 在流体面 uv 坐标处触发一次爆发，缺省为正中 */
    burst(u?: number, v?: number): void
    /** 清空并重新铺底 */
    reset(): void
    /** 换调色板 */
    setPalette(palette?: FluidPaletteInput): void
    /** 换底色（主题切换时调用） */
    setBaseColor(color: FluidRgb): void
    /** 释放全部 GL 资源与监听 */
    dispose(): void
}

/** 一层可渲染的浮点纹理 */
interface FluidFbo {
    texture: WebGLTexture
    fbo: WebGLFramebuffer
    width: number
    height: number
    texelSizeX: number
    texelSizeY: number
    attach(unit: number): number
}

/** 一对可乒乓交换的纹理 */
interface FluidDoubleFbo {
    width: number
    height: number
    texelSizeX: number
    texelSizeY: number
    read: FluidFbo
    write: FluidFbo
    swap(): void
}

/** 编译好的着色器程序与 uniform 位置表 */
interface FluidProgram {
    bind(): void
    /** uniform 名到位置。未使用的 uniform 会被编译器裁掉，取值可能为 null */
    u: Record<string, WebGLUniformLocation | null>
}

/* ==================== 实现 ==================== */

/**
 * 创建流体引擎
 *
 * @param options 引擎创建入参
 * @returns 引擎句柄。WebGL2 或浮点渲染目标不可用时 ok 为 false，其余方法为空操作
 * @author xiangwei
 */
export function createFluidEngine(options: FluidEngineOptions): FluidEngine {
    const canvas = options.canvas
    const pointerTarget = options.pointerTarget ?? canvas
    const config = { ...DEFAULT_CONFIG }
    const intensity = options.intensity ?? 1
    const glowStrength = options.glow ?? 0
    const quality = options.quality ?? DEFAULT_FLUID_QUALITY
    const halo = Math.max(0, options.halo ?? 0)
    const interactive = options.interactive ?? true
    const ambientEnabled = options.ambient ?? true
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    let palette = resolvePalette(options.palette)
    let baseColor: FluidRgb = options.baseColor ?? [0.031, 0.043, 0.086]

    const context = canvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false
    })

    // EXT_color_buffer_float 是 RGBA16F 能作为渲染目标的前提，没有它整套模拟无从谈起
    const supported = Boolean(context && context.getExtension('EXT_color_buffer_float'))
    if (!context || !supported) {
        return {
            ok: false,
            start: noop,
            stop: noop,
            resize: noop,
            burst: noop,
            reset: noop,
            setPalette: noop,
            setBaseColor: noop,
            dispose: noop
        }
    }

    // 另起一个非空常量：上面那道闸门之后上下文必然存在，
    // 但内层函数是闭包，TS 不会把外层的收窄带进去
    const gl: WebGL2RenderingContext = context

    let programs: {
        clear: FluidProgram
        splat: FluidProgram
        advection: FluidProgram
        curl: FluidProgram
        vorticity: FluidProgram
        divergence: FluidProgram
        pressure: FluidProgram
        gradient: FluidProgram
        display: FluidProgram
    } | null = null

    let velocity: FluidDoubleFbo | null = null
    let dye: FluidDoubleFbo | null = null
    let curlFbo: FluidFbo | null = null
    let divergenceFbo: FluidFbo | null = null
    let pressure: FluidDoubleFbo | null = null

    let layout = resolveFluidLayout({
        cssWidth: 0,
        cssHeight: 0,
        dpr: 1,
        radiusCss: 0,
        quality,
        halo
    })
    /** 流体面的 CSS 尺寸，指针坐标换算要用 */
    let surfaceCssWidth = 1
    let surfaceCssHeight = 1

    let raf = 0
    let running = false
    let lastTime = 0
    let clock = 0
    let hue = 0

    const pointer = {
        u: 0.5,
        v: 0.5,
        x: 0,
        y: 0,
        px: 0,
        py: 0,
        inside: false,
        moved: false,
        /** 最近一次有效搅动的时刻（clock 秒），用于判断空置源该不该让位 */
        lastActive: -Infinity
    }

    /* ---------- GL 基础设施 ---------- */

    /**
     * 编译并链接一个片元着色器程序
     *
     * @param fragSource 片元着色器源码
     * @returns 程序句柄
     * @author xiangwei
     */
    function createProgram(fragSource: string): FluidProgram {
        const compile = (type: number, source: string): WebGLShader => {
            const shader = gl.createShader(type)
            if (!shader) throw new Error('无法创建着色器对象')
            gl.shaderSource(shader, source)
            gl.compileShader(shader)
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
                throw new Error(`着色器编译失败：${gl.getShaderInfoLog(shader) ?? ''}`)
            }
            return shader
        }

        const program = gl.createProgram()
        if (!program) throw new Error('无法创建着色器程序')
        gl.attachShader(program, compile(gl.VERTEX_SHADER, BASE_VERT))
        gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragSource))
        gl.linkProgram(program)
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            throw new Error(`着色器程序链接失败：${gl.getProgramInfoLog(program) ?? ''}`)
        }

        const uniforms: Record<string, WebGLUniformLocation | null> = {}
        const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number
        for (let i = 0; i < count; i++) {
            const info = gl.getActiveUniform(program, i)
            if (!info) continue
            uniforms[info.name] = gl.getUniformLocation(program, info.name)
        }

        return {
            u: uniforms,
            bind: () => gl.useProgram(program)
        }
    }

    /**
     * 创建一层 RGBA16F 渲染目标
     *
     * @param width 宽（设备像素）
     * @param height 高（设备像素）
     * @returns 纹理与帧缓冲句柄
     * @author xiangwei
     */
    function createFbo(width: number, height: number): FluidFbo {
        gl.activeTexture(gl.TEXTURE0)
        const texture = gl.createTexture()
        gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null)

        const fbo = gl.createFramebuffer()
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
        gl.viewport(0, 0, width, height)
        gl.clearColor(0, 0, 0, 1)
        gl.clear(gl.COLOR_BUFFER_BIT)

        return {
            texture,
            fbo,
            width,
            height,
            texelSizeX: 1 / width,
            texelSizeY: 1 / height,
            attach: (unit: number) => {
                gl.activeTexture(gl.TEXTURE0 + unit)
                gl.bindTexture(gl.TEXTURE_2D, texture)
                return unit
            }
        }
    }

    /**
     * 创建一对可乒乓交换的渲染目标
     *
     * @param width 宽（设备像素）
     * @param height 高（设备像素）
     * @returns 双缓冲句柄
     * @author xiangwei
     */
    function createDoubleFbo(width: number, height: number): FluidDoubleFbo {
        let first = createFbo(width, height)
        let second = createFbo(width, height)
        return {
            width,
            height,
            texelSizeX: first.texelSizeX,
            texelSizeY: first.texelSizeY,
            get read() {
                return first
            },
            get write() {
                return second
            },
            swap() {
                const temp = first
                first = second
                second = temp
            }
        }
    }

    /** 建立着色器程序与全屏四边形（初始化与上下文恢复共用） */
    function createResources(): void {
        programs = {
            clear: createProgram(CLEAR_FRAG),
            splat: createProgram(SPLAT_FRAG),
            advection: createProgram(ADVECTION_FRAG),
            curl: createProgram(CURL_FRAG),
            vorticity: createProgram(VORTICITY_FRAG),
            divergence: createProgram(DIVERGENCE_FRAG),
            pressure: createProgram(PRESSURE_FRAG),
            gradient: createProgram(GRADIENT_FRAG),
            display: createProgram(DISPLAY_FRAG)
        }

        const quad = gl.createBuffer()
        gl.bindBuffer(gl.ARRAY_BUFFER, quad)
        gl.bufferData(
            gl.ARRAY_BUFFER,
            new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
            gl.STATIC_DRAW
        )
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
        gl.enableVertexAttribArray(0)
    }

    /**
     * 把当前程序绘制到目标帧缓冲
     *
     * 用 TRIANGLE_STRIP 四个顶点直接绘制，不走索引缓冲：实测部分软件光栅化后端
     * （GPU 被浏览器拉黑时回退到它）用 drawElements 画全屏四边形只覆盖约 3/4 像素，
     * 画面会被斜切掉一角，且 glError 仍为 0；drawArrays 在两个后端上都是满覆盖。
     *
     * @param target 目标渲染目标，null 表示屏幕
     * @author xiangwei
     */
    function blit(target: FluidFbo | null): void {
        if (target) {
            gl.viewport(0, 0, target.width, target.height)
            gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo)
        } else {
            gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
            gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }

    /* ---------- 注入 ---------- */

    /**
     * 取一段调色板颜色并按强度缩放
     *
     * @param offset 环上的偏移量，用来让不同来源取到不同颜色
     * @param strength 强度
     * @returns RGB 三元组
     * @author xiangwei
     */
    function tintAt(offset: number, strength: number): FluidRgb {
        return scaleColor(samplePalette(palette, hue + offset), strength * intensity)
    }

    /**
     * 注入一次：速度与染料各写一遍
     *
     * @param x 流体面 uv 横坐标
     * @param y 流体面 uv 纵坐标
     * @param vx 速度横分量（设备像素 / 秒）
     * @param vy 速度纵分量
     * @param rgb 染料颜色（已含强度）
     * @param radius 高斯核半径参数
     * @author xiangwei
     */
    function splat(
        x: number,
        y: number,
        vx: number,
        vy: number,
        rgb: FluidRgb,
        radius: number
    ): void {
        if (!programs || !velocity || !dye) return
        const splatProgram = programs.splat
        splatProgram.bind()
        gl.uniform1i(splatProgram.u.uTarget, velocity.read.attach(0))
        gl.uniform1f(splatProgram.u.aspectRatio, layout.aspect)
        gl.uniform1f(splatProgram.u.radius, radius)
        gl.uniform2f(splatProgram.u.point, x, y)
        gl.uniform3f(splatProgram.u.color, vx, vy, 0)
        blit(velocity.write)
        velocity.swap()

        gl.uniform1i(splatProgram.u.uTarget, dye.read.attach(0))
        gl.uniform3f(splatProgram.u.color, rgb[0], rgb[1], rgb[2])
        blit(dye.write)
        dye.swap()
    }

    /**
     * 铺一层底色染料，保证第一帧就是活的
     *
     * @author xiangwei
     */
    function seed(): void {
        for (let i = 0; i < SEED_BLOBS; i++) {
            const x = 0.13 + (0.74 * i) / (SEED_BLOBS - 1)
            const y = 0.5 + 0.26 * Math.sin(i * 1.9)
            splat(
                x,
                y,
                (Math.random() - 0.5) * 40,
                (Math.random() - 0.5) * 40,
                tintAt(i / SEED_BLOBS, SEED_DYE),
                0.028
            )
        }
    }

    /**
     * 触发一次爆发：中心一大团外加放射状的小股射流
     *
     * @param x 流体面 uv 横坐标
     * @param y 流体面 uv 纵坐标
     * @author xiangwei
     */
    function burstAt(x: number, y: number): void {
        const rgb = tintAt(Math.random(), BURST_DYE)
        const spokes = 11
        for (let i = 0; i < spokes; i++) {
            const angle = (i / spokes) * Math.PI * 2 + Math.random() * 0.4
            const offset = 0.02 + Math.random() * 0.05
            const speed = 240 + Math.random() * 180
            splat(
                x + Math.cos(angle) * offset,
                y + Math.sin(angle) * offset,
                Math.cos(angle) * speed * intensity,
                Math.sin(angle) * speed * intensity,
                rgb,
                BURST_SPOKE_RADIUS
            )
        }
        splat(x, y, 0, 0, rgb, BURST_CORE_RADIUS)
    }

    /* ---------- 求解 ---------- */

    /**
     * 推进一个时间步
     *
     * @param dt 步长（秒）
     * @author xiangwei
     */
    function step(dt: number): void {
        if (!programs || !velocity || !dye || !curlFbo || !divergenceFbo || !pressure) return
        const p = programs
        const texelX = velocity.texelSizeX
        const texelY = velocity.texelSizeY

        p.curl.bind()
        gl.uniform2f(p.curl.u.texelSize, texelX, texelY)
        gl.uniform1i(p.curl.u.uVelocity, velocity.read.attach(0))
        blit(curlFbo)

        p.vorticity.bind()
        gl.uniform2f(p.vorticity.u.texelSize, texelX, texelY)
        gl.uniform1i(p.vorticity.u.uVelocity, velocity.read.attach(0))
        gl.uniform1i(p.vorticity.u.uCurl, curlFbo.attach(1))
        gl.uniform1f(p.vorticity.u.curl, config.curl)
        gl.uniform1f(p.vorticity.u.dt, dt)
        blit(velocity.write)
        velocity.swap()

        p.divergence.bind()
        gl.uniform2f(p.divergence.u.texelSize, texelX, texelY)
        gl.uniform1i(p.divergence.u.uVelocity, velocity.read.attach(0))
        blit(divergenceFbo)

        p.clear.bind()
        gl.uniform1i(p.clear.u.uTexture, pressure.read.attach(0))
        gl.uniform1f(p.clear.u.value, 0.8)
        blit(pressure.write)
        pressure.swap()

        p.pressure.bind()
        gl.uniform2f(p.pressure.u.texelSize, texelX, texelY)
        gl.uniform1i(p.pressure.u.uDivergence, divergenceFbo.attach(0))
        for (let i = 0; i < config.pressureIterations; i++) {
            gl.uniform1i(p.pressure.u.uPressure, pressure.read.attach(1))
            blit(pressure.write)
            pressure.swap()
        }

        p.gradient.bind()
        gl.uniform2f(p.gradient.u.texelSize, texelX, texelY)
        gl.uniform1i(p.gradient.u.uPressure, pressure.read.attach(0))
        gl.uniform1i(p.gradient.u.uVelocity, velocity.read.attach(1))
        blit(velocity.write)
        velocity.swap()

        p.advection.bind()
        gl.uniform2f(p.advection.u.texelSize, texelX, texelY)
        gl.uniform2f(p.advection.u.dyeTexelSize, texelX, texelY)
        gl.uniform1i(p.advection.u.uVelocity, velocity.read.attach(0))
        gl.uniform1i(p.advection.u.uSource, velocity.read.attach(0))
        gl.uniform1f(p.advection.u.dt, dt)
        gl.uniform1f(p.advection.u.dissipation, config.velocityDissipation)
        blit(velocity.write)
        velocity.swap()

        gl.uniform2f(p.advection.u.dyeTexelSize, dye.texelSizeX, dye.texelSizeY)
        gl.uniform1i(p.advection.u.uVelocity, velocity.read.attach(0))
        gl.uniform1i(p.advection.u.uSource, dye.read.attach(1))
        gl.uniform1f(p.advection.u.dissipation, config.dyeDissipation)
        blit(dye.write)
        dye.swap()
    }

    /**
     * 合成到屏幕
     *
     * @author xiangwei
     */
    function render(): void {
        if (!programs || !dye) return
        const display = programs.display
        display.bind()
        gl.uniform1i(display.u.uTexture, dye.read.attach(0))
        gl.uniform2f(display.u.uCanvas, layout.canvasWidth, layout.canvasHeight)
        gl.uniform2f(display.u.uButton, layout.surfaceWidth, layout.surfaceHeight)
        gl.uniform1f(display.u.uRadius, layout.radius)
        gl.uniform1f(display.u.uDpr, layout.dpr)
        gl.uniform1f(display.u.uGlow, glowStrength)
        gl.uniform3f(display.u.uBase, baseColor[0], baseColor[1], baseColor[2])
        blit(null)
    }

    /**
     * 空置涌动：让三个虚拟源沿利萨如曲线缓慢推进，按钮始终是活的
     *
     * @param dt 步长（秒）
     * @author xiangwei
     */
    function stepAmbient(dt: number): void {
        const stirring = pointer.inside && clock - pointer.lastActive < AMBIENT_SUPPRESS_SEC
        const gain = stirring ? AMBIENT_HOVER_DAMP : 1
        const amount = AMBIENT_DYE_PER_SEC * dt * gain
        for (let i = 0; i < AMBIENT_SOURCES.length; i++) {
            const source = AMBIENT_SOURCES[i]
            const x = 0.5 + source.ax * Math.sin(clock * source.sx + source.px)
            const y = 0.5 + source.ay * Math.cos(clock * source.sy + source.py)
            // 位置对时间求导即注入速度的方向，源沿自己的路径「推」着流体走
            const dx = source.ax * source.sx * Math.cos(clock * source.sx + source.px)
            const dy = -source.ay * source.sy * Math.sin(clock * source.sy + source.py)
            splat(
                x,
                y,
                dx * layout.surfaceWidth * AMBIENT_SPEED_GAIN * gain,
                dy * layout.surfaceHeight * AMBIENT_SPEED_GAIN * gain,
                tintAt(i * 0.31, amount),
                AMBIENT_RADIUS
            )
        }
    }

    /* ---------- 主循环 ---------- */

    /**
     * 单帧回调
     *
     * @param now 当前时间戳
     * @author xiangwei
     */
    function frame(now: number): void {
        raf = 0
        if (!running) return
        raf = window.requestAnimationFrame(frame)

        const dt = Math.min((now - lastTime) / 1000, MAX_DT)
        lastTime = now
        clock += dt
        hue += dt * HUE_DRIFT

        // 指针拖拽：把本帧位移换算成速度，与帧率无关
        if (interactive && pointer.moved && pointer.inside) {
            const instant = Math.max(dt, MIN_DT)
            let vx = ((pointer.x - pointer.px) / instant) * DRAG_GAIN * intensity
            let vy = ((pointer.y - pointer.py) / instant) * DRAG_GAIN * intensity
            const speed = Math.hypot(vx, vy)
            if (speed > MAX_SPEED) {
                vx = (vx / speed) * MAX_SPEED
                vy = (vy / speed) * MAX_SPEED
            }
            if (speed > 0.5) {
                splat(pointer.u, pointer.v, vx, vy, tintAt(0, DRAG_DYE), DRAG_RADIUS)
            }
            pointer.px = pointer.x
            pointer.py = pointer.y
            pointer.moved = false
        }

        if (ambientEnabled && !reducedMotion) stepAmbient(dt)

        gl.disable(gl.BLEND)
        step(dt)
        render()
    }

    /* ---------- 尺寸 ---------- */

    /**
     * 重新度量并重建全部纹理
     *
     * @param force 为 true 时无视尺寸未变直接重建（上下文恢复后必须重建）
     * @author xiangwei
     */
    function resizeInternal(force: boolean): void {
        const box = options.measure()
        const next = resolveFluidLayout({
            cssWidth: box.width,
            cssHeight: box.height,
            dpr: window.devicePixelRatio || 1,
            radiusCss: box.radius,
            quality,
            halo
        })
        if (
            !force &&
            next.canvasWidth === layout.canvasWidth &&
            next.canvasHeight === layout.canvasHeight &&
            next.radius === layout.radius
        ) {
            return
        }

        layout = next
        surfaceCssWidth = Math.max(1, box.width)
        surfaceCssHeight = Math.max(1, box.height)
        canvas.width = layout.canvasWidth
        canvas.height = layout.canvasHeight

        velocity = createDoubleFbo(layout.velocityWidth, layout.velocityHeight)
        dye = createDoubleFbo(layout.dyeWidth, layout.dyeHeight)
        curlFbo = createFbo(layout.velocityWidth, layout.velocityHeight)
        divergenceFbo = createFbo(layout.velocityWidth, layout.velocityHeight)
        pressure = createDoubleFbo(layout.velocityWidth, layout.velocityHeight)

        seed()
    }

    /* ---------- 交互 ---------- */

    /**
     * 把指针事件换算到流体面的 uv 与设备像素坐标
     *
     * @param event 指针事件
     * @returns 换算结果，inside 表示是否落在流体面内
     * @author xiangwei
     */
    function readPointer(event: PointerEvent): {
        u: number
        v: number
        x: number
        y: number
        inside: boolean
    } {
        const rect = canvas.getBoundingClientRect()
        // 全程在 CSS 像素下换算：画布比流体面大一圈 halo，先刨掉再归一化。
        // halo 存的是设备像素，除以生效 dpr 才是 CSS 像素
        const haloCss = layout.halo / layout.dpr
        const u = (event.clientX - rect.left - haloCss) / surfaceCssWidth
        const v = 1 - (event.clientY - rect.top - haloCss) / surfaceCssHeight
        return {
            u,
            v,
            x: u * layout.surfaceWidth,
            y: v * layout.surfaceHeight,
            inside: u >= 0 && u <= 1 && v >= 0 && v <= 1
        }
    }

    /**
     * 指针移动：记录位置并置脏，真正的注入在主循环里按帧合并
     *
     * @param event 指针事件
     * @author xiangwei
     */
    function onPointerMove(event: PointerEvent): void {
        if (!interactive) return
        const point = readPointer(event)
        if (point.inside !== pointer.inside) {
            pointer.inside = point.inside
            pointer.px = point.x
            pointer.py = point.y
        }
        pointer.u = point.u
        pointer.v = point.v
        pointer.x = point.x
        pointer.y = point.y
        if (point.inside) {
            pointer.moved = true
            pointer.lastActive = clock
        }
    }

    /**
     * 指针离开：结束本次拖拽
     *
     * @author xiangwei
     */
    function onPointerLeave(): void {
        pointer.inside = false
        pointer.moved = false
    }

    /**
     * 指针按下：在当前落点爆发
     *
     * @param event 指针事件
     * @author xiangwei
     */
    function onPointerDown(event: PointerEvent): void {
        if (!interactive) return
        const point = readPointer(event)
        if (!point.inside) return
        pointer.inside = true
        pointer.u = point.u
        pointer.v = point.v
        pointer.x = point.x
        pointer.y = point.y
        pointer.px = point.x
        pointer.py = point.y
        pointer.moved = false
        pointer.lastActive = clock
        burstAt(point.u, point.v)
    }

    /* ---------- 上下文丢失 ---------- */

    /**
     * 上下文丢失：阻止默认行为以便浏览器尝试恢复，并停掉循环
     *
     * @param event 上下文事件
     * @author xiangwei
     */
    function onContextLost(event: Event): void {
        event.preventDefault()
        stop()
        programs = null
        velocity = null
        dye = null
        curlFbo = null
        divergenceFbo = null
        pressure = null
    }

    /**
     * 上下文恢复：所有 GL 对象都已失效，重建后重新铺底
     *
     * @author xiangwei
     */
    function onContextRestored(): void {
        createResources()
        resizeInternal(true)
        start()
    }

    /* ---------- 生命周期 ---------- */

    /**
     * 启动渲染循环
     *
     * @author xiangwei
     */
    function start(): void {
        if (running) return
        running = true
        // 从静止重新起步时重置基准时间，否则首帧会拿到一个跨越整个静止期的 dt
        lastTime = performance.now()
        if (!raf) raf = window.requestAnimationFrame(frame)
    }

    /**
     * 停止渲染循环：真正取消动画帧，离屏组件不占任何帧预算
     *
     * @author xiangwei
     */
    function stop(): void {
        if (!running) return
        running = false
        if (raf) {
            window.cancelAnimationFrame(raf)
            raf = 0
        }
    }

    /** 空操作，用于不支持时的兜底句柄 */
    function noop(): void {
        /* 无 WebGL2 时所有操作都是空操作 */
    }

    /* ---------- 装配 ---------- */

    createResources()
    resizeInternal(true)
    gl.canvas.addEventListener('webglcontextlost', onContextLost)
    gl.canvas.addEventListener('webglcontextrestored', onContextRestored)
    pointerTarget.addEventListener('pointermove', onPointerMove)
    pointerTarget.addEventListener('pointerleave', onPointerLeave)
    pointerTarget.addEventListener('pointerdown', onPointerDown)

    return {
        ok: true,
        start,
        stop,
        resize: () => resizeInternal(false),
        burst: (u = 0.5, v = 0.5) => burstAt(u, v),
        reset: () => {
            if (!velocity || !dye || !pressure) return
            const velWidth = velocity.width
            const velHeight = velocity.height
            const dyeWidth = dye.width
            const dyeHeight = dye.height
            velocity = createDoubleFbo(velWidth, velHeight)
            dye = createDoubleFbo(dyeWidth, dyeHeight)
            pressure = createDoubleFbo(velWidth, velHeight)
            seed()
        },
        setPalette: (next) => {
            palette = resolvePalette(next)
        },
        setBaseColor: (color) => {
            baseColor = color
        },
        dispose: () => {
            stop()
            window.cancelAnimationFrame(raf)
            raf = 0
            pointerTarget.removeEventListener('pointermove', onPointerMove)
            pointerTarget.removeEventListener('pointerleave', onPointerLeave)
            pointerTarget.removeEventListener('pointerdown', onPointerDown)
            canvas.removeEventListener('webglcontextlost', onContextLost)
            canvas.removeEventListener('webglcontextrestored', onContextRestored)
            // Electron 里页面长驻，及时归还上下文，避免反复挂载组件时耗尽浏览器的上下文配额
            gl.getExtension('WEBGL_lose_context')?.loseContext()
            programs = null
            velocity = null
            dye = null
            curlFbo = null
            divergenceFbo = null
            pressure = null
        }
    }
}
