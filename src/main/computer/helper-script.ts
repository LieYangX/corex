/**
 * 桌面操作助手脚本（PowerShell）
 *
 * 以字符串常量的形式随主进程一起打包，运行时落盘到 data/computer/helper.ps1 再启动。
 * 放在代码里而不是作为静态资源，是为了避开 asar 内脚本无法被 PowerShell 读取的问题，
 * 开发环境与打包环境用同一份路径逻辑。
 *
 * 协议：stdin 每行一个 JSON 命令，stdout 每行一个 JSON 结果（id 对齐）。
 */

/** 脚本版本：内容变化时用于触发重新落盘 */
export const HELPER_VERSION = '1'

/** 常驻助手脚本正文 */
export const HELPER_SCRIPT = String.raw`# CoreX 桌面操作助手：常驻进程，逐行读 JSON 命令，逐行回 JSON 结果
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class CoreXNative
{
    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT
    {
        public uint type;
        public INPUTUNION u;
    }

    private const uint INPUT_KEYBOARD = 1;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const uint KEYEVENTF_UNICODE = 0x0004;

    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out POINT point);

    [DllImport("user32.dll")]
    public static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    private static extern uint MapVirtualKey(uint uCode, uint uMapType);

    [DllImport("user32.dll")]
    public static extern int GetSystemMetrics(int index);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    // 按下虚拟键：带上真实扫描码，Win 组合键（win+r 等）才会被系统识别
    public static bool KeyDown(ushort vk)
    {
        INPUT[] inputs = new INPUT[1];
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].u.ki.wVk = vk;
        inputs[0].u.ki.wScan = (ushort)MapVirtualKey(vk, 0);
        inputs[0].u.ki.dwFlags = 0;
        return SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT))) == 1;
    }

    // 抬起虚拟键
    public static bool KeyUp(ushort vk)
    {
        INPUT[] inputs = new INPUT[1];
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].u.ki.wVk = vk;
        inputs[0].u.ki.wScan = (ushort)MapVirtualKey(vk, 0);
        inputs[0].u.ki.dwFlags = KEYEVENTF_KEYUP;
        return SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT))) == 1;
    }

    // 组合键：顺序按下，反序抬起
    public static void KeyCombo(ushort[] vks)
    {
        for (int i = 0; i < vks.Length; i++) { KeyDown(vks[i]); }
        for (int i = vks.Length - 1; i >= 0; i--) { KeyUp(vks[i]); }
    }

    // 直接投递 Unicode 字符：绕过输入法、不占用剪贴板
    public static void TypeUnicode(string text)
    {
        foreach (char ch in text)
        {
            INPUT[] down = new INPUT[1];
            down[0].type = INPUT_KEYBOARD;
            down[0].u.ki.wVk = 0;
            down[0].u.ki.wScan = ch;
            down[0].u.ki.dwFlags = KEYEVENTF_UNICODE;
            SendInput(1, down, Marshal.SizeOf(typeof(INPUT)));

            INPUT[] up = new INPUT[1];
            up[0].type = INPUT_KEYBOARD;
            up[0].u.ki.wVk = 0;
            up[0].u.ki.wScan = ch;
            up[0].u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
            SendInput(1, up, Marshal.SizeOf(typeof(INPUT)));
        }
    }
}
'@

# 声明本进程为 Per-Monitor DPI Aware，保证截图像素与鼠标坐标同为物理像素
try {
    [void][CoreXNative]::SetProcessDpiAwarenessContext([IntPtr]::new(-4))
} catch {
    [void][CoreXNative]::SetProcessDPIAware()
}

# 虚拟屏边界常量（多显示器时可能为负值）
$SM_XVIRTUALSCREEN = 76
$SM_YVIRTUALSCREEN = 77
$SM_CXVIRTUALSCREEN = 78
$SM_CYVIRTUALSCREEN = 79

# 鼠标事件标志
$MOUSEEVENTF_LEFTDOWN = 0x0002
$MOUSEEVENTF_LEFTUP = 0x0004
$MOUSEEVENTF_RIGHTDOWN = 0x0008
$MOUSEEVENTF_RIGHTUP = 0x0010
$MOUSEEVENTF_MIDDLEDOWN = 0x0020
$MOUSEEVENTF_MIDDLEUP = 0x0040
$MOUSEEVENTF_WHEEL = 0x0800
$KEYEVENTF_KEYUP = 0x0002

# 常用虚拟键码表（其余单字符按键按 ASCII 推算）
$script:VkMap = @{
    'ctrl' = 0x11; 'control' = 0x11; 'shift' = 0x10; 'alt' = 0x12; 'win' = 0x5B
    'enter' = 0x0D; 'return' = 0x0D; 'tab' = 0x09; 'esc' = 0x1B; 'escape' = 0x1B
    'space' = 0x20; 'backspace' = 0x08; 'delete' = 0x2E; 'insert' = 0x2D
    'up' = 0x26; 'down' = 0x28; 'left' = 0x25; 'right' = 0x27
    'home' = 0x24; 'end' = 0x23; 'pageup' = 0x21; 'pagedown' = 0x22
    'f1' = 0x70; 'f2' = 0x71; 'f3' = 0x72; 'f4' = 0x73; 'f5' = 0x74; 'f6' = 0x75
    'f7' = 0x76; 'f8' = 0x77; 'f9' = 0x78; 'f10' = 0x79; 'f11' = 0x7A; 'f12' = 0x7B
}

# 回写一行 JSON 结果
function Send-Reply {
    param($Id, $Ok, $Data, $Err)
    $obj = [ordered]@{ id = $Id; ok = $Ok }
    if ($Ok) {
        $obj['data'] = $Data
    } else {
        $obj['error'] = $Err
    }
    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 10))
    [Console]::Out.Flush()
}

# 按键名转虚拟键码
function Get-VkCode {
    param([string]$Name)
    $key = $Name.Trim().ToLower()
    if ($script:VkMap.ContainsKey($key)) {
        return [byte]$script:VkMap[$key]
    }
    if ($key.Length -eq 1) {
        return [byte][int][char]$key.ToUpper()
    }
    throw "unknown key: $Name"
}

# 执行组合键（如 ctrl+shift+t）：走 SendInput + 真实扫描码，Win 组合键也能触发
function Invoke-Keys {
    param([string]$Keys)
    $parts = $Keys -split '\+'
    $codes = New-Object System.Collections.Generic.List[uint16]
    foreach ($p in $parts) {
        $codes.Add([uint16](Get-VkCode $p))
    }
    [CoreXNative]::KeyCombo($codes.ToArray())
    Start-Sleep -Milliseconds 40
}

# 按下 + 抬起一次鼠标按键
function Invoke-ClickButton {
    param([string]$Button)
    $down = $MOUSEEVENTF_LEFTDOWN
    $up = $MOUSEEVENTF_LEFTUP
    if ($Button -eq 'right') {
        $down = $MOUSEEVENTF_RIGHTDOWN
        $up = $MOUSEEVENTF_RIGHTUP
    } elseif ($Button -eq 'middle') {
        $down = $MOUSEEVENTF_MIDDLEDOWN
        $up = $MOUSEEVENTF_MIDDLEUP
    }
    [CoreXNative]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 20
    [CoreXNative]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
}

# 主循环：一行一个命令，异常不外抛，只回错误
while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) {
        break
    }
    if ($line.Trim().Length -eq 0) {
        continue
    }

    $req = $null
    try {
        $req = $line | ConvertFrom-Json
        $cmd = $req.cmd

        if ($cmd -eq 'ping') {
            Send-Reply $req.id $true @{ pong = $true; pid = $PID } $null
        }
        elseif ($cmd -eq 'info') {
            $vx = [CoreXNative]::GetSystemMetrics($SM_XVIRTUALSCREEN)
            $vy = [CoreXNative]::GetSystemMetrics($SM_YVIRTUALSCREEN)
            $vw = [CoreXNative]::GetSystemMetrics($SM_CXVIRTUALSCREEN)
            $vh = [CoreXNative]::GetSystemMetrics($SM_CYVIRTUALSCREEN)
            Send-Reply $req.id $true @{
                originX = $vx; originY = $vy; width = $vw; height = $vh
            } $null
        }
        elseif ($cmd -eq 'screenshot') {
            $vx = [CoreXNative]::GetSystemMetrics($SM_XVIRTUALSCREEN)
            $vy = [CoreXNative]::GetSystemMetrics($SM_YVIRTUALSCREEN)
            $vw = [CoreXNative]::GetSystemMetrics($SM_CXVIRTUALSCREEN)
            $vh = [CoreXNative]::GetSystemMetrics($SM_CYVIRTUALSCREEN)
            $bmp = New-Object System.Drawing.Bitmap -ArgumentList $vw, $vh
            $graphics = [System.Drawing.Graphics]::FromImage($bmp)
            $graphics.CopyFromScreen($vx, $vy, 0, 0, (New-Object System.Drawing.Size -ArgumentList $vw, $vh))
            $bmp.Save($req.path, [System.Drawing.Imaging.ImageFormat]::Png)
            $graphics.Dispose()
            $bmp.Dispose()
            Send-Reply $req.id $true @{
                path = $req.path; originX = $vx; originY = $vy; width = $vw; height = $vh
            } $null
        }
        elseif ($cmd -eq 'move') {
            [void][CoreXNative]::SetCursorPos([int]$req.x, [int]$req.y)
            Send-Reply $req.id $true @{ x = [int]$req.x; y = [int]$req.y } $null
        }
        elseif ($cmd -eq 'click') {
            [void][CoreXNative]::SetCursorPos([int]$req.x, [int]$req.y)
            Start-Sleep -Milliseconds 30
            $count = 1
            if ($null -ne $req.count) {
                $count = [int]$req.count
            }
            $button = 'left'
            if ($null -ne $req.button) {
                $button = [string]$req.button
            }
            for ($i = 0; $i -lt $count; $i++) {
                Invoke-ClickButton $button
                Start-Sleep -Milliseconds 60
            }
            Send-Reply $req.id $true @{ x = [int]$req.x; y = [int]$req.y; count = $count; button = $button } $null
        }
        elseif ($cmd -eq 'scroll') {
            if ($null -ne $req.x -and $null -ne $req.y) {
                [void][CoreXNative]::SetCursorPos([int]$req.x, [int]$req.y)
                Start-Sleep -Milliseconds 30
            }
            [CoreXNative]::mouse_event($MOUSEEVENTF_WHEEL, 0, 0, [int]$req.delta, [UIntPtr]::Zero)
            Send-Reply $req.id $true @{ delta = [int]$req.delta } $null
        }
        elseif ($cmd -eq 'drag') {
            [void][CoreXNative]::SetCursorPos([int]$req.fromX, [int]$req.fromY)
            Start-Sleep -Milliseconds 50
            [CoreXNative]::mouse_event($MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 80
            $steps = 12
            for ($i = 1; $i -le $steps; $i++) {
                $nx = [int]([int]$req.fromX + (([int]$req.toX - [int]$req.fromX) * $i / $steps))
                $ny = [int]([int]$req.fromY + (([int]$req.toY - [int]$req.fromY) * $i / $steps))
                [void][CoreXNative]::SetCursorPos($nx, $ny)
                Start-Sleep -Milliseconds 25
            }
            Start-Sleep -Milliseconds 80
            [CoreXNative]::mouse_event($MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
            Send-Reply $req.id $true @{ fromX = [int]$req.fromX; fromY = [int]$req.fromY; toX = [int]$req.toX; toY = [int]$req.toY } $null
        }
        elseif ($cmd -eq 'key') {
            Invoke-Keys ([string]$req.keys)
            Send-Reply $req.id $true @{ keys = [string]$req.keys } $null
        }
        elseif ($cmd -eq 'type_unicode') {
            [CoreXNative]::TypeUnicode([string]$req.text)
            Start-Sleep -Milliseconds 40
            Send-Reply $req.id $true @{ length = ([string]$req.text).Length } $null
        }
        else {
            Send-Reply $req.id $false $null "unknown command: $cmd"
        }
    } catch {
        $replyId = 0
        if ($null -ne $req -and $null -ne $req.id) {
            $replyId = $req.id
        }
        Send-Reply $replyId $false $null $_.Exception.Message
    }
}
`
