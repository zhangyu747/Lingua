# 灵语 Lingua

灵语是一款面向 Windows x64 的 Deadlock 文字聊天翻译工具。它能把外语消息译成中文，也能在发送前将中文译成英文。你可以选择只显示译文或同时保留原文，并用自己的译名覆盖默认术语。

[下载 Lingua v1.1.0 Windows x64 安装包](https://github.com/zhangyu747/Lingua/releases/download/v1.1.0/Lingua_1.1.0_x64_setup.exe) · [版本说明和校验文件](https://github.com/zhangyu747/Lingua/releases/tag/v1.1.0)

下载安装前请核对 SHA-256。应用内更新会校验 Tauri 签名。EXE 没有 Windows 代码签名，系统可能提示未知发布者。

> v1.0.0 用户可以在「软件设置」中检查更新。使用 Deadlock Mod Manager 时先选好配置，退出游戏后再到灵语的「插件管理」中重新检测。

## 快速开始

1. 退出游戏，运行 `Lingua_1.1.0_x64_setup.exe`，选择独立安装目录。一般无需管理员权限。
2. 打开灵语，按向导检测 Steam 和 Deadlock。已安装且完整的聊天插件可以跳过。修改游戏文件前先检查预览。
3. 选用免费的 Bing，或填入自己的 DeepSeek API Key。保存后测试连接。使用本地加密通道时，请先阅读证书说明再决定是否授权。
4. 在首页确认翻译服务运行中，随后自行打开游戏。关闭主窗口默认收进托盘，完全退出会停止翻译。

灵语免费使用，没有广告，不设置收费功能。在线翻译需要联网，DeepSeek 可能按第三方费率收费。后续维护以必要的错误修复和游戏兼容性为主。

## 文档

- [安装、翻译引擎、插件、排障及卸载](使用指南.md)
- [隐私与本地证书](隐私和证书.md)
- [构建与测试](构建说明.md)
- [已知限制](已知问题.md)
- [来源及许可](来源与许可.md) · [GPL v3](LICENSE) · [功能差异](功能差异.md)

基于 [c1375rick 的 BabelTower v1.2.5](https://github.com/c1375rick/BabelTower/tree/v1.2.5) 二次开发。感谢原作者和贡献者，灵语与原项目及 Valve 无官方隶属关系。
