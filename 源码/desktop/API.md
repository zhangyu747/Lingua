# 桌面接口

管理请求经 Rust 命令白名单和 POST /desktop/v1/rpc，使用每次启动的私有令牌。方法定义见 src/contracts.ts、src-tauri/src/main.rs 和 core/desktop/admin.js。删除 open_management、openManagement、webUrl、根路径重定向、独立管理页、完整网页配置及上游版本查询。stats.reset 和 cache.clear 须分别传 confirmed 为 true。

保留 /bridge、/watch、/btipc/dl、/api/v1/health、translate、config、configsync、watch、gamenames、quickchat 及对应游戏测试与回执通道。游戏写配置限 ui.uiLang 与 ui.outgoingTarget 字符串。其余从桌面端提交。正式端口 8791/8792，验收端口 19201/19202。游戏通道不使用桌面令牌，不应将回环端口转发至公网。
更新由 Rust 端 check_update、install_update、cancel_update 处理。前端仅提交已展示版本号和进度通道，不能指定下载地址或公钥。
plugin.preview 在 action 为 uninstall 时可传 restore:true 恢复接管备份。默认完全卸载。执行时必须提交预览 id 和 confirmed:true，后端绑定预览模式及哈希并复检。
