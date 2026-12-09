# 发布到 npm

版本 PR 合入 `main` 后，**由仓库管理员推送正式标签触发发布**。标签格式为 `v<版本>-<提交 SHA 前 7 位>`，例如 `v1.0.2-abc1234`。

```mermaid
sequenceDiagram
    actor U as 标签创建者
    participant G as GitHub
    participant A as GitHub Actions
    participant N as npm

    U->>U: 在要发布的提交上创建本地标签
    U->>G: git push origin refs/tags/$tag
    alt 操作者没有仓库管理员权限
        G-->>U: 拒绝推送
    else 仓库管理员
        G->>A: 接受标签并启动 publish.yml
        A->>A: 核对版本号、短 SHA 及提交是否已合入 main
        A->>A: 标签校验通过后，构建、测试并打包
        alt 标签校验、构建或测试失败
            A-->>U: 停止发布
        else 全部通过
            A->>N: 通过 npm-release 环境的 OIDC 授权发布已测试的包
            A->>N: 查询 latest 和包的完整性
            N-->>A: 返回版本号和 SHA-512
            A-->>U: 报告两项结果是否与构建产物一致
        end
    end
```

在干净的检出目录切到要发布的提交，执行以下命令。

```bash
version=$(node -p "require('./package.json').version")
commit=$(git rev-parse HEAD)
tag="v${version}-${commit:0:7}"
git tag "$tag" "$commit" && git push origin "refs/tags/$tag"
```

`publish.yml` 校验标签、运行测试并发布构建产物。请在 Actions 中确认 npm 的 `latest` 和包的完整性均已通过校验。若发布后的核验失败，可重跑原工作流。
