# 发版用的构建镜像：在 x64 Linux 上编出 macOS、Windows、Linux 的命令行和桌面端安装包。
# 云效按 .yunxiao/release.yml 从通用制品仓库下载它的归档再载入，本机也能用它跑 build.sh。
#
#   本机用：docker build --platform linux/amd64 -t innotitan-release:local scripts/packaging
#   给云效：docker buildx build --platform linux/amd64 --provenance=false -t innotitan-release:local \
#             --output type=docker,dest=-,compression=uncompressed,force-compression=true scripts/packaging \
#             | xz -T0 > innotitan-release.tar.xz
#
# 云效的单个制品最大 2G，直接 docker save 会超，所以导出不压缩的层再整体用 xz 压。
# 改了这里的版本要重新做归档、重新上传。
FROM node:24-bookworm

ARG RUST_VERSION=1.100.1
ARG ZIG_VERSION=0.17.1
ARG ZIGBUILD_VERSION=0.25.1
ARG RCODESIGN_VERSION=0.29.0
ARG PNPM_VERSION=12.18.0

# 32 位 wine：NSIS 生成卸载程序时要运行一次安装包。qemu 用来试运行 ARM64 的命令行。
RUN dpkg --add-architecture i386 \
  && apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential clang cmake nasm ninja-build python3-venv \
    qemu-user wine wine32 wine64 xorriso zip \
  && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:/opt/zig/bin:$PATH
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain "$RUST_VERSION" \
    -t x86_64-unknown-linux-musl -t aarch64-unknown-linux-musl \
    -t x86_64-pc-windows-gnu -t aarch64-pc-windows-gnullvm \
    -t aarch64-apple-darwin -t x86_64-apple-darwin

RUN python3 -m venv /opt/zig \
  && /opt/zig/bin/pip install --no-cache-dir "ziglang==$ZIG_VERSION" "cargo-zigbuild==$ZIGBUILD_VERSION"

RUN curl -fsSL "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F${RCODESIGN_VERSION}/apple-codesign-${RCODESIGN_VERSION}-x86_64-unknown-linux-musl.tar.gz" \
  | tar -xz --strip-components=1 --no-same-owner -C /usr/local/bin --wildcards '*/rcodesign'

RUN npm install -g "pnpm@$PNPM_VERSION"

# 先建好 wine 的环境，免得每次打包都等它初始化。
# Debian 12 的 wine 8 没有 bcryptprimitives.dll，Rust 程序取随机数要用，补上才能试运行 Windows 的命令行。
# （Debian 13 的 wine 10 自带它，但在 Apple 芯片的 Docker 里跑不了 32 位的 NSIS 程序。）
ENV WINEPREFIX=/opt/wine WINEDEBUG=-all WINEDLLOVERRIDES=winemenubuilder.exe=d
COPY bcryptprimitives.c /tmp/
RUN wineboot --init && wineserver --wait \
  && /opt/zig/bin/python -m ziglang cc -target x86_64-windows-gnu -shared -s \
    -o /opt/wine/drive_c/windows/system32/bcryptprimitives.dll /tmp/bcryptprimitives.c -ladvapi32 \
  && rm /tmp/bcryptprimitives.c
