# 罗佳受保护发行构建

## 目标

开发仓库保留完整、可维护的源代码；交付给普通用户的 Windows、Windows 7 和麒麟安装包默认使用受保护构建，避免用户直接从安装目录阅读或复制核心实现。

这是一项工程化的源码暴露抑制措施，不是密码学意义上的不可逆加密。只要程序必须在用户控制的计算机上执行，就无法承诺抵抗专业逆向分析。

## 默认保护范围

- `core` 与 `connectors` 中的一方 JavaScript/CJS 在暂存目录内完成混淆，仓库源码不被改写。
- Windows 启动控制器随发行构建一起混淆。
- `services` 中的 Python 辅助程序使用目标 Python 版本编译为优化字节码，安装包不保留 `.py` 文件。
- 前端继续使用 Vite 的生产构建产物，不携带源映射。
- 麒麟构建默认不再生成源码压缩包。
- 每个安装包的 `MANIFEST.json` 记录保护模式、处理文件数和保护边界，便于审核。

以下内容必须保持可读，因为它们是用户可配置或模型运行时需要读取的数据，而非核心实现：Skill、ReportSpec、报告模板、Word 模板、README、许可证、NOTICE，以及 Linux 安装与诊断脚本。第三方 `node_modules` 也不做混淆，以避免破坏原生模块、许可证信息和供应链审计能力。

## 构建命令

```powershell
npm run package:windows
npm run package:windows7
npm run package:kylin
```

麒麟包要求构建机存在 Python 3.8。无法自动发现时：

```powershell
$env:DASHOU_PYTHON38_EXECUTABLE = 'C:\Python38\python.exe'
npm run package:kylin
```

只有内部确实需要源码归档时，才显式启用：

```powershell
$env:DASHOU_INCLUDE_SOURCE_BUNDLE = '1'
npm run package:kylin
```

不要向普通用户分发该源码归档。

## 安全边界

受保护发行版主要防止随手查看、复制粘贴和低成本改包。混淆后的 JavaScript 与 Python 字节码仍可能被有经验的逆向人员分析。若后续需要保护高价值算法，应把相应能力放在受控内网服务端，通过有权限、可审计的 Tool 接口调用；客户端只保留协议与最小业务逻辑。

API Key、数据库口令等秘密不属于代码保护问题，仍只应保存在用户本机私有数据目录或环境变量中，绝不能写入安装包。
