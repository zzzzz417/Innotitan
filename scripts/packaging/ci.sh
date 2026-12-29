#!/usr/bin/env bash
# 流水线用：载入构建镜像的归档，在里面跑测试、编译全部平台，产物放到仓库根目录的 dist/。
#
#   scripts/packaging/ci.sh <构建镜像的归档>
#
# 要有 docker 命令和能连上的 Docker Daemon。归档怎么做见 scripts/packaging/Dockerfile。
# 环境变量 INNOTITAN_VERSION、TARGETS、WIN_CSC_LINK、WIN_CSC_KEY_PASSWORD 的意思见 build.sh。
set -euo pipefail
archive=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
cd "$(dirname "$0")/../.."

docker info >/dev/null || {
  echo "连不上 Docker Daemon。在云效的任务设置里打开「开启 Docker Daemon」再跑。" >&2
  exit 1
}

echo "== 载入构建镜像"
# 按内容认压缩格式，不看文件名。
case $(head -c 2 "$archive" | od -An -tx1 | tr -d ' \n') in
  fd37) unpack="xz -dc" ;;
  1f8b) unpack="gzip -dc" ;;
  *) unpack=cat ;;
esac
loaded=$($unpack "$archive" | docker load)
echo "$loaded"
image=$(echo "$loaded" | sed -n 's/^Loaded image: //p' | head -n 1)
[ -n "$image" ] || { echo "归档里没有带名字的镜像，按 Dockerfile 开头的命令重新做" >&2; exit 1; }

# 代码和产物用 docker cp 进出：Daemon 不一定和这里共用文件系统，挂目录可能是空的。
container=$(docker create --platform linux/amd64 -w /src \
  -e INNOTITAN_VERSION -e TARGETS -e WIN_CSC_LINK -e WIN_CSC_KEY_PASSWORD \
  -e CARGO_TARGET_DIR=/tmp/innotitan-target \
  -e npm_config_registry=https://registry.npmmirror.com \
  -e ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
  -e ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ \
  "$image" bash -c '
    set -e
    # 国内构建机从镜像站下载 Rust 的包；npm、Electron 和打包工具的镜像站在上面的环境变量里。
    printf "%s\n" "[source.crates-io]" "replace-with = \"rsproxy\"" \
      "[source.rsproxy]" "registry = \"sparse+https://rsproxy.cn/index/\"" > /opt/cargo/config.toml
    cargo test --workspace --locked
    bash scripts/packaging/build.sh
  ')
trap 'docker rm -f "$container" >/dev/null' EXIT
docker cp . "$container:/src"
docker start -a "$container"
docker cp "$container:/src/dist" .
