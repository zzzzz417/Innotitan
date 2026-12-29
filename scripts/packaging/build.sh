#!/usr/bin/env bash
# 在 x64 Linux 上编出全部平台的发布文件，放到仓库根目录的 dist/。要用的工具见 .github/archive/release-linux.yml 里的安装步骤。
#
#   scripts/packaging/build.sh                 全部
#   scripts/packaging/build.sh kernel          只编各平台的内核
#   scripts/packaging/build.sh cli desktop     用编好的内核打命令行包、桌面端安装包
#
# 环境变量：
#   INNOTITAN_VERSION    版本号，如 0.2.0；不设时命令行包用提交号，桌面端用 package.json 里的
#   TARGETS              只处理这几个平台，如 "macos-arm64 windows-x64"
#   WIN_CSC_LINK、WIN_CSC_KEY_PASSWORD    Windows 签名证书和密码，不设就不签名
#   CARGO_TARGET_DIR     编译目录，默认 target/
#
# macOS 的包只有临时签名（ad-hoc），没有证书签名和公证。
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$root/target}
: "${INNOTITAN_VERSION:=}"
[ -n "$INNOTITAN_VERSION" ] && export INNOTITAN_VERSION
TARGETS=${TARGETS:-linux-x64 linux-arm64 windows-x64 windows-arm64 macos-arm64 macos-x64}
label=${INNOTITAN_VERSION:-$(git rev-parse --short=7 HEAD)}
mkdir -p dist

triple() {
  case $1 in
    linux-x64) echo x86_64-unknown-linux-musl ;;
    linux-arm64) echo aarch64-unknown-linux-musl ;;
    windows-x64) echo x86_64-pc-windows-gnu ;;
    windows-arm64) echo aarch64-pc-windows-gnullvm ;;
    macos-arm64) echo aarch64-apple-darwin ;;
    macos-x64) echo x86_64-apple-darwin ;;
    *) echo "不认识的平台 $1" >&2; return 1 ;;
  esac
}

kernel_path() {
  local exe=innotitan
  [[ $1 == windows-* ]] && exe=innotitan.exe
  echo "$CARGO_TARGET_DIR/$(triple "$1")/release/$exe"
}

build_kernel() {
  local name=$1 target
  target=$(triple "$name")
  echo "== 内核 $name"
  if [[ $name == macos-* ]]; then
    # 系统框架用仓库里的链接桩，不需要苹果的 SDK。最低系统不写明的话 zig 会用较新的版本。
    SDKROOT=$root/scripts/packaging/macos-stubs MACOSX_DEPLOYMENT_TARGET=11.0 \
      cargo zigbuild --release --locked -p innotitan-cli --target "$target"
  else
    cargo zigbuild --release --locked -p innotitan-cli --target "$target"
  fi
}

# 能在这台机器上跑的（直接、qemu、wine）都试运行一下，核对版本号。
smoke() {
  local name=$1 bin out
  bin=$(kernel_path "$name")
  case $name in
    linux-x64) out=$("$bin" --version) ;;
    linux-arm64) out=$(qemu-aarch64 "$bin" --version) ;;
    windows-x64) out=$(wine "$bin" --version | tr -d '\r') ;;
    *) echo "$name 不能在这里试运行"; return ;;
  esac
  echo "$name：$out"
  [[ $out == innotitan\ * && $out == *"$INNOTITAN_VERSION"* ]]
}

package_cli() {
  local name=$1 dir work
  dir=innotitan-cli-$label-$name
  work=$(mktemp -d)
  mkdir "$work/$dir"
  cp README.md "$(kernel_path "$name")" "$work/$dir/"
  if [[ $name == windows-* ]]; then
    rm -f "dist/$dir.zip"
    (cd "$work" && zip -qr "$root/dist/$dir.zip" "$dir")
  else
    tar -czf "dist/$dir.tar.gz" --owner=0 --group=0 -C "$work" "$dir"
  fi
  rm -rf "$work"
}

package_desktop() {
  local name=$1 version_args=() args version app stem work
  # Windows ARM64 和 Linux ARM64 只出命令行。
  case $name in
    linux-x64) args=(--linux --x64) ;;
    windows-x64) args=(--win --x64) ;;
    macos-arm64) args=(--mac dir --arm64) ;;
    macos-x64) args=(--mac dir --x64) ;;
    *) return 0 ;;
  esac
  echo "== 桌面端 $name"
  cd "$root/apps/desktop"
  version=${INNOTITAN_VERSION:-$(node -p "require('./package.json').version")}
  [ -n "$INNOTITAN_VERSION" ] && version_args=("-c.extraMetadata.version=$INNOTITAN_VERSION")
  INNOTITAN_KERNEL=$(kernel_path "$name") node scripts/stage-kernel.mjs
  (
    unset CSC_LINK CSC_KEY_PASSWORD
    if [[ $name == windows-* && -n ${WIN_CSC_LINK:-} ]]; then
      export CSC_LINK=$WIN_CSC_LINK CSC_KEY_PASSWORD=${WIN_CSC_KEY_PASSWORD:-}
    else
      # 空的证书变量也会被当成配了证书。
      unset WIN_CSC_LINK WIN_CSC_KEY_PASSWORD
      export CSC_IDENTITY_AUTO_DISCOVERY=false
    fi
    pnpm exec electron-builder "${args[@]}" --publish never "${version_args[@]}"
  )
  case $name in
    linux-x64) cp "release/Innotitan-$version"-linux-*.AppImage "$root/dist/" ;;
    windows-x64) cp "release/Innotitan-$version"-win-*.exe "$root/dist/" ;;
    macos-*)
      if [[ $name == macos-arm64 ]]; then
        app=release/mac-arm64/Innotitan.app stem=Innotitan-$version-mac-arm64
      else
        app=release/mac/Innotitan.app stem=Innotitan-$version-mac-x64
      fi
      # 打包时改过 Electron 自带的文件，原来的签名失效了；不重新签，Apple 芯片的 Mac 不让运行。
      rcodesign sign "$app"
      rm -f "$root/dist/$stem.zip" "$root/dist/$stem.dmg"
      (cd "$(dirname "$app")" && zip -qry "$root/dist/$stem.zip" Innotitan.app)
      work=$(mktemp -d)
      cp -a "$app" "$work/"
      ln -s /Applications "$work/Applications"
      node "$root/scripts/packaging/make-dmg.mjs" "$work" "Innotitan $version" "$root/dist/$stem.dmg"
      rm -rf "$work"
      ;;
  esac
  cd "$root"
}

[ $# -gt 0 ] || set -- kernel cli desktop
for step in "$@"; do
  case $step in
    kernel) for t in $TARGETS; do build_kernel "$t"; smoke "$t"; done ;;
    cli) for t in $TARGETS; do package_cli "$t"; done ;;
    desktop)
      # 只有命令行的平台不用编界面。
      [[ $TARGETS =~ linux-x64|windows-x64|macos- ]] || continue
      pnpm install --frozen-lockfile
      # 8 GB 内存的机器上 Node 默认只给约 2 GB 堆，编界面不够。
      NODE_OPTIONS=--max-old-space-size=4096 pnpm desktop:build
      for t in $TARGETS; do package_desktop "$t"; done
      ;;
    *) echo "不认识的步骤 $step（kernel、cli、desktop）" >&2; exit 1 ;;
  esac
done
(cd dist && find . -maxdepth 1 -type f ! -name SHA256SUMS -printf '%P\n' | sort | xargs sha256sum > SHA256SUMS && cat SHA256SUMS)
