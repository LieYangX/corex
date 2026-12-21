/**
 * 局域网传输模块出口
 *
 * 对外只暴露 transfer.service 的业务函数，内部实现
 * （HTTP 服务 / 令牌 / 网卡 / 存储 / 二维码）不对外透传。
 */

export {
    addTransferFiles,
    clearTransferMessages,
    getTransferQrcode,
    getTransferSettingsSnapshot,
    getTransferStatus,
    initTransferOnStartup,
    listTransferDevices,
    listTransferFiles,
    listTransferMessages,
    openTransferDir,
    openTransferFile,
    pickTransferFiles,
    pushClipboardToMobile,
    readPcClipboard,
    removeTransferDevice,
    removeTransferFile,
    removeTransferMessage,
    rotateTransferAccessToken,
    sendTransferMessage,
    setTransferAddress,
    startTransfer,
    stopTransfer,
    subscribeTransferEvents,
    updateTransferDevice,
    updateTransferSettings,
    writePcClipboard
} from './transfer.service'
