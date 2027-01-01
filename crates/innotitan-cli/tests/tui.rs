//! 交互界面的端到端测试：在伪终端里启动真的 `innotitan`，按键操作，用终端模拟器看屏幕。
//! 模型服务和 OpenSCAD 都是假的。

#![cfg(unix)]

use std::io::{Read, Write};
use std::num::NonZero;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde_json::json;

#[path = "../../innotitan-core/tests/common/mod.rs"]
mod common;
use common::{Reply, answer, call, start_model, texts, tool_output};

const CTRL_C: &str = "\x03";
const ESC: &str = "\x1b";
const DOWN: &str = "\x1b[B";
const RIGHT: &str = "\x1b[C";
const PAGE_DOWN: &str = "\x1b[6~";
const WHEEL_UP: &str = "\x1b[<64;5;5M";

fn cells(count: u16) -> NonZero<u16> {
    NonZero::new(count).unwrap()
}

struct Terminal {
    child: Box<dyn Child + Send + Sync>,
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    parser: Arc<Mutex<vt100::Parser>>,
}

impl Terminal {
    fn start(dir: &Path, args: &[&str]) -> Self {
        let size = PtySize { rows: 30, cols: 80, pixel_width: 0, pixel_height: 0 };
        let pair = native_pty_system().openpty(size).unwrap();
        let mut command = CommandBuilder::new(env!("CARGO_BIN_EXE_innotitan"));
        command.cwd(dir.join("project"));
        command.args(args);
        command.env("INNOTITAN_HOME", dir.join("home"));
        command.env("OPENSCAD_BIN", dir.join("openscad"));
        command.env("TERM", "xterm-256color");
        // 找不到看图程序，`/shot` 就不会真的弹出窗口。
        command.env("PATH", "");
        let child = pair.slave.spawn_command(command).unwrap();
        let parser = Arc::new(Mutex::new(vt100::Parser::new(cells(30), cells(80), 1000)));
        let writer = Arc::new(Mutex::new(pair.master.take_writer().unwrap()));
        let mut reader = pair.master.try_clone_reader().unwrap();
        std::thread::spawn({
            let (parser, writer) = (parser.clone(), writer.clone());
            move || {
                let mut buffer = [0; 4096];
                while let Ok(count @ 1..) = reader.read(&mut buffer) {
                    parser.lock().unwrap().process(&buffer[..count]);
                    // 回答“支不支持键盘增强”的查询，不然程序要等到超时。
                    if buffer[..count].windows(3).any(|w| w == b"\x1b[c") {
                        writer.lock().unwrap().write_all(b"\x1b[?62c").unwrap();
                    }
                }
            }
        });
        Self { child, master: pair.master, writer, parser }
    }

    fn send(&self, keys: &str) {
        self.writer.lock().unwrap().write_all(keys.as_bytes()).unwrap();
    }

    fn screen(&self) -> String {
        self.parser.lock().unwrap().screen().contents()
    }

    fn wait(&self, what: &str, ready: impl Fn(&str) -> bool) -> String {
        let started = Instant::now();
        loop {
            let screen = self.screen();
            if ready(&screen) {
                return screen;
            }
            assert!(started.elapsed() < Duration::from_secs(60), "没等到「{what}」：\n{screen}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn see(&self, text: &str) -> String {
        self.wait(text, |screen| screen.contains(text))
    }

    /// 输入一段话，等它显示出来再回车。
    fn say(&self, text: &str) {
        self.send(text);
        self.see(text);
        self.send("\r");
    }

    fn quit(mut self) -> String {
        self.send(CTRL_C);
        self.see("再按一次 Ctrl+C 退出");
        self.send(CTRL_C);
        let started = Instant::now();
        while self.child.try_wait().unwrap().is_none() {
            assert!(started.elapsed() < Duration::from_secs(60), "没有退出：\n{}", self.screen());
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(self.child.wait().unwrap().success());
        std::thread::sleep(Duration::from_millis(100));
        self.screen()
    }
}

async fn setup(replies: Vec<Reply>) -> (tempfile::TempDir, Arc<Mutex<Vec<common::Recorded>>>) {
    let (base, requests) = start_model(replies).await;
    let dir = tempfile::tempdir().unwrap();
    for name in ["home", "project"] {
        std::fs::create_dir(dir.path().join(name)).unwrap();
    }
    let auth = json!({"anthropic": {"baseUrl": base, "apiKey": "sk-test"}});
    std::fs::write(dir.path().join("home/auth.json"), auth.to_string()).unwrap();
    std::fs::write(dir.path().join("project/main.scad"), "size = 20;\ncube(size);\n").unwrap();
    let openscad = dir.path().join("openscad");
    let mesh = "OFF\\n4 4 0\\n0 0 0\\n9 0 0\\n0 9 0\\n0 0 9\\n3 0 2 1\\n3 0 1 3\\n3 0 3 2\\n3 1 2 3\\n";
    std::fs::write(&openscad, format!("#!/bin/sh\nprintf '{mesh}' > \"$3\"\n")).unwrap();
    std::fs::set_permissions(&openscad, std::fs::Permissions::from_mode(0o755)).unwrap();
    (dir, requests)
}

fn question() -> Reply {
    let input = json!({"questions": [{
        "header": "尺寸", "question": "外形多大？",
        "options": [{"label": "100×60", "recommended": true}, {"label": "80×50"}]
    }]});
    call("ask_1", "ask_user", input)
}

#[tokio::test(flavor = "multi_thread")]
async fn edits_a_model_and_resumes_the_session() {
    let edit = json!({"file_path": "main.scad", "old_string": "size = 20;", "new_string": "size = 30;"});
    let (dir, requests) = setup(vec![
        call("edit_1", "apply_edit", edit),
        answer("改好了，边长 **30** mm。"),
        answer("还是 30。"),
    ])
    .await;

    std::fs::create_dir(dir.path().join("project/parts")).unwrap();
    std::fs::write(dir.path().join("project/parts/lid.scad"), "cube(5);\n").unwrap();
    let terminal = Terminal::start(dir.path(), &[]);
    terminal.see("描述想做的模型");
    terminal.say("改成 30mm");
    let screen = terminal.see("完成 · 2 步");
    for text in ["› 改成 30mm", "● 修改 main.scad", "- size = 20;", "+ size = 30;", "改好了，边长 30 mm。"] {
        assert!(screen.contains(text), "缺少 {text}：\n{screen}");
    }
    assert_eq!(std::fs::read_to_string(dir.path().join("project/main.scad")).unwrap(), "size = 30;\ncube(size);\n");

    // 内置命令不发给模型。
    terminal.say("/render");
    terminal.see("Bounding box: 9 × 9 × 9");
    terminal.say("/shot 30 20");
    let shot = ".innotitan/screenshots/0001-az30-el20.png";
    terminal.see(shot);
    assert!(std::fs::read(dir.path().join("project").join(shot)).unwrap().starts_with(b"\x89PNG"));
    terminal.say("/shot parts/lid.scad front");
    let shot = ".innotitan/screenshots/0002-lid-front.png";
    terminal.see(shot);
    assert!(dir.path().join("project").join(shot).is_file());
    terminal.say("/shot parts/no.scad");
    terminal.see("项目里没有 parts/no.scad");
    terminal.say("/export step");
    terminal.see("用法：/export glb");
    terminal.say("/export glb");
    terminal.see("已导出：main.glb");
    terminal.say("/export glb");
    terminal.see("已导出：main-2.glb");
    assert!(std::fs::read(dir.path().join("project/main-2.glb")).unwrap().starts_with(b"glTF"));
    terminal.say("/sim");
    terminal.see("还没有仿真说明");
    let spec = r#"{"parts": {"a": {"module": "a();", "material": "pla"}}, "cases": [{"name": "放着", "support": {"face": "bottom"}}]}"#;
    std::fs::write(dir.path().join("project/main.sim.json"), spec).unwrap();
    terminal.say("/sim");
    terminal.see(".innotitan/sim/0001/");
    let screen = terminal.quit();
    assert!(screen.contains("继续这段对话：innotitan --resume"), "{screen}");
    // 全屏界面收起来了，终端原来的内容还在。
    assert!(!screen.contains("改好了") && screen.contains("已创建默认配置"), "{screen}");

    let terminal = Terminal::start(dir.path(), &["--resume"]);
    let screen = terminal.see("已有 1 轮");
    assert!(screen.contains("› 改成 30mm") && screen.contains("+ size = 30;"), "{screen}");
    terminal.say("现在多大");
    terminal.see("还是 30。");
    terminal.quit();
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert!(texts(&requests[2].body).iter().any(|text| text.contains("改成 30mm")));
}

#[tokio::test(flavor = "multi_thread")]
async fn answers_questions_and_interrupts() {
    let (dir, requests) = setup(vec![question(), answer("按 80×50 做。"), question(), answer("收到。")]).await;
    let terminal = Terminal::start(dir.path(), &[]);
    terminal.see("描述想做的模型");

    // 换模型。
    terminal.say("/model");
    terminal.see("选择模型");
    terminal.send(DOWN);
    terminal.send("\r");
    terminal.see("之后用 blind-model");

    // 选第二项。
    terminal.say("做个盒子");
    terminal.see("外形多大？");
    terminal.send("2");
    let screen = terminal.see("按 80×50 做。");
    assert!(screen.contains("? 尺寸：80×50"), "{screen}");

    // 提问时中断，再接着说。
    terminal.see("完成 · 2 步");
    terminal.say("再做一个");
    terminal.wait("第二次提问", |screen| screen.contains("Esc 中断") && screen.contains("外形多大？"));
    terminal.send(ESC);
    terminal.see("已中断");
    terminal.say("算了");
    terminal.see("收到。");
    terminal.quit();

    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 4);
    assert_eq!(requests[0].body["model"], "blind-model");
    assert!(tool_output(&requests[1].body, "ask_1").contains("80×50"));
}

#[tokio::test(flavor = "multi_thread")]
async fn goes_back_to_change_answers() {
    let ask = |header: &str, question: &str| {
        json!({"header": header, "question": question, "options": [{"label": "甲", "recommended": true}, {"label": "乙"}]})
    };
    let input = json!({"questions": [ask("尺寸", "多大？"), ask("固定", "怎么固定？")]});
    let (dir, requests) = setup(vec![call("ask_1", "ask_user", input), answer("明白。")]).await;
    let terminal = Terminal::start(dir.path(), &[]);
    terminal.see("描述想做的模型");
    terminal.say("做个盒子");
    terminal.see("多大？");
    terminal.send("1");
    terminal.see("怎么固定？");

    // 回上一题，之前的选择还在；改成自己填。
    terminal.send("\x1b[D");
    let screen = terminal.see("多大？");
    assert!(screen.contains("› 1. 甲（推荐） ✓"), "{screen}");
    terminal.send("3");
    terminal.see("Esc 返回选项");
    terminal.send("90");
    terminal.see("自己填：90");
    terminal.send("\r");
    terminal.see("怎么固定？");
    terminal.send("2");

    // 核对页里再改一次，填过的内容接着改。
    let screen = terminal.see("核对回答");
    assert!(screen.contains("1. 尺寸：90") && screen.contains("2. 固定：乙") && screen.contains("› 3. 提交"), "{screen}");
    terminal.send("1");
    terminal.see("多大？");
    terminal.send("\r");
    terminal.see("自己填 ✓：90");
    terminal.send("×50\r");
    terminal.see("1. 尺寸：90×50");
    terminal.send("\r");
    terminal.see("明白。");
    terminal.quit();

    let output = tool_output(&requests.lock().unwrap()[1].body, "ask_1");
    assert!(output.contains("90×50") && output.contains("乙"), "{output}");
}

#[tokio::test(flavor = "multi_thread")]
async fn adjusts_model_parameters() {
    let (dir, requests) = setup(vec![answer("好。")]).await;
    let model = dir.path().join("project/main.scad");
    let source = "/* [尺寸] */\n// @studio {\"label\":\"宽度\",\"unit\":\"mm\"}\nwidth = 60; // [40:5:120]\n\
        /* [外观] */\nstyle = \"round\"; // [round:圆角, square:直角, bevel:倒角]\nlid = true;\ncube(width);\n";
    std::fs::write(&model, source).unwrap();
    let terminal = Terminal::start(dir.path(), &[]);
    terminal.see("描述想做的模型");

    terminal.say("/params");
    let screen = terminal.see("Enter 应用并截图");
    for text in ["尺寸", "› 宽度 width", "60 mm  40 – 120", "圆角 / 直角 / 倒角", "lid", "开"] {
        assert!(screen.contains(text), "缺少 {text}：\n{screen}");
    }
    terminal.send(RIGHT);
    terminal.see("60 mm → 65 mm");
    // 超出范围不收，改好再确定。
    terminal.send("200\r");
    terminal.see("width 要在 40 到 120 之间");
    terminal.send("\x7f\x7f\x7f80\r");
    terminal.see("60 mm → 80 mm");
    terminal.send(DOWN);
    terminal.see("› style");
    terminal.send(RIGHT);
    terminal.see("圆角 → 直角");
    terminal.send(DOWN);
    terminal.send(" ");
    terminal.see("开 → 关");
    assert_eq!(std::fs::read_to_string(&model).unwrap(), source, "确定之前不写文件");
    terminal.send("\r");
    let shot = ".innotitan/screenshots/0001-isometric.png";
    let screen = terminal.see(shot);
    assert!(dir.path().join("project").join(shot).is_file());
    assert!(screen.contains("Bounding box: 9 × 9 × 9") && screen.contains("宽度 width：60 mm → 80 mm") && screen.contains("lid：开 → 关"), "{screen}");
    let expected = source.replace("= 60", "= 80").replace("\"round\"", "\"square\"").replace("= true", "= false");
    assert_eq!(std::fs::read_to_string(&model).unwrap(), expected);

    // 直接改，不截图；不合适的值不写。
    std::fs::remove_dir_all(dir.path().join("project/.innotitan")).unwrap();
    terminal.say("/paramsWithoutShot width=100 style=bevel");
    terminal.see("80 mm → 100 mm");
    assert!(!dir.path().join("project/.innotitan/screenshots").exists());
    terminal.say("/params depth=5");
    terminal.see("不认识 depth=5");
    let expected = expected.replace("= 80", "= 100").replace("square\"", "bevel\"");
    assert_eq!(std::fs::read_to_string(&model).unwrap(), expected);

    // 模型下一轮看到的是新值。
    terminal.say("继续");
    terminal.see("好。");
    terminal.quit();
    assert!(texts(&requests.lock().unwrap()[0].body).iter().any(|text| text.contains("width = 100;")));
}

/// 一轮进行中也能截图；模型自己截的图同样存在项目里。
#[tokio::test(flavor = "multi_thread")]
async fn takes_screenshots_while_a_turn_runs() {
    let shot = call("shot_1", "get_preview_screenshot", json!({"view": "top"}));
    // 模型等放行了才回复，之前这一轮一直在进行，机器再慢也一样。
    let gate = Arc::new(tokio::sync::Notify::new());
    let (dir, requests) = setup(vec![Reply::Hold(gate.clone(), Box::new(shot)), answer("看过了。")]).await;
    let terminal = Terminal::start(dir.path(), &[]);
    terminal.see("描述想做的模型");
    terminal.say("看看顶面");
    terminal.see("Esc 中断");
    terminal.say("/shot front");
    terminal.say("/shot left");
    let screen = terminal.wait("两张截图", |screen| screen.contains("-front.png") && screen.contains("-left.png"));
    assert!(!screen.contains("看过了。") && screen.contains("Esc 中断"), "{screen}");
    terminal.say("/export stl");
    let screen = terminal.see("已导出：main.stl");
    assert!(!screen.contains("看过了。") && screen.contains("AI 还在改"), "{screen}");
    gate.notify_one();
    let screen = terminal.see("看过了。");
    assert!(screen.contains("● 截图 top") && screen.contains(".innotitan/screenshots/0003-top.png"), "{screen}");
    terminal.quit();
    assert!(tool_output(&requests.lock().unwrap()[1].body, "shot_1").contains("0003-top.png"));
}

#[tokio::test(flavor = "multi_thread")]
async fn edits_multiline_input_and_survives_resizing() {
    let (dir, requests) = setup(vec![answer("好。")]).await;
    let terminal = Terminal::start(dir.path(), &[]);
    terminal.see("描述想做的模型");

    // 粘贴多行不会直接发出去；@ 补全文件名。
    terminal.send("\x1b[200~第一行\n第二行\x1b[201~");
    terminal.see("第二行");
    terminal.send(" @mai");
    terminal.see("› main.scad");
    terminal.send("\t");
    terminal.see("第二行 main.scad");

    for (rows, cols) in [(30, 50), (12, 90)] {
        terminal.parser.lock().unwrap().screen_mut().set_size(cells(rows), cells(cols));
        terminal.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).unwrap();
        let rule = "─".repeat(usize::from(cols) - 1);
        terminal.wait("新宽度的输入框", |screen| {
            // 输入框固定在最下面。
            let lines: Vec<&str> = screen.lines().map(str::trim_end).collect();
            lines.iter().filter(|line| **line == rule).count() == 2 && lines[usize::from(rows) - 2] == rule
        });
    }
    terminal.send("\r");
    terminal.see("好。");
    terminal.see("完成 · 1 步");
    terminal.quit();
    let requests = requests.lock().unwrap();
    assert!(texts(&requests[0].body).iter().any(|text| text.contains("第一行\n第二行 main.scad")));
}

#[tokio::test(flavor = "multi_thread")]
async fn folds_long_pastes_and_attaches_dropped_images() {
    let (dir, requests) = setup(vec![answer("看到了。"), answer("又看了一遍。")]).await;
    // 1×1 的 PNG。
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let path = dir.path().join("ref.png");
    std::fs::write(&path, base64::engine::general_purpose::STANDARD.decode(png).unwrap()).unwrap();
    let terminal = Terminal::start(dir.path(), &[]);
    terminal.see("描述想做的模型");

    let long: Vec<String> = (1..=40).map(|n| format!("尺寸{n}")).collect();
    terminal.send(&format!("\x1b[200~{}\x1b[201~", long.join("\r")));
    let screen = terminal.see("[粘贴 #1，40 行]");
    assert!(!screen.contains("尺寸40"), "{screen}");
    terminal.send(&format!("\x1b[200~{}\x1b[201~", path.display()));
    terminal.see("行][image#1]");
    // 再附一张，退格一次整个删掉，这张就不发。
    terminal.send(&format!("\x1b[200~{}\x1b[201~", path.display()));
    terminal.see("[image#1][image#2]");
    terminal.send("\x7f");
    terminal.send(" 照着做");
    terminal.see("[image#1] 照着做");
    terminal.send("\r");
    let screen = terminal.see("标题：假标题");
    assert!(screen.contains("› 尺寸1") && screen.contains("…另 30 行") && !screen.contains("张参考图"), "{screen}");
    // 翻历史拿回来的还是折叠的，图也还在。
    terminal.send("\x1b[A");
    terminal.see("› [粘贴 #1，40 行][image#1] 照着做");
    terminal.send("\r");
    terminal.see("又看了一遍。");
    terminal.say("/title 我的支架");
    terminal.see("标题：我的支架");
    terminal.send("草稿");
    terminal.see("› 草稿");
    // 输入框不为空时，第一次 Ctrl+C 只清空它。
    terminal.send("\x03");
    terminal.see("描述想做的模型");
    terminal.quit();

    let requests = requests.lock().unwrap();
    let images = |body| common::blocks(body).iter().filter(|block| block["type"] == "image").count();
    let body = &requests[0].body;
    assert!(texts(body).iter().any(|text| text.contains(&format!("{}[image#1] 照着做", long.join("\n")))));
    assert!(texts(body).iter().any(|text| text.contains("image#1 ref.png")));
    assert_eq!(images(body), 1);
    assert!(images(&requests[1].body) >= 1);
    let sessions = std::fs::read_dir(dir.path().join("home/sessions")).unwrap().next().unwrap().unwrap();
    let saved = std::fs::read_to_string(sessions.path()).unwrap();
    assert!(saved.contains("假标题") && saved.trim_end().ends_with(r#"{"type":"title","title":"我的支架"}"#));
}

#[tokio::test(flavor = "multi_thread")]
async fn scrolls_through_the_transcript() {
    let long: Vec<String> = (1..=60).map(|n| format!("第{n}行")).collect();
    let (dir, _) = setup(vec![answer(&long.join("\n")), answer("新的回答。")]).await;
    let terminal = Terminal::start(dir.path(), &[]);
    terminal.see("描述想做的模型");
    terminal.say("说长一点");
    let screen = terminal.see("完成 · 1 步");
    assert!(screen.contains("第60行") && !screen.contains("第1行"), "{screen}");

    // 滚轮往上翻到头，输入框还在底部。
    for _ in 0..30 {
        terminal.send(WHEEL_UP);
    }
    let screen = terminal.see("› 说长一点");
    assert!(screen.contains("第1行") && screen.contains("下面还有") && screen.contains("描述想做的模型"), "{screen}");
    terminal.send(PAGE_DOWN);
    let screen = terminal.wait("下一页", |screen| !screen.contains("› 说长一点"));
    assert!(screen.contains("下面还有"), "{screen}");

    // 发消息回到最新。
    terminal.say("继续");
    let screen = terminal.see("新的回答。");
    assert!(!screen.contains("下面还有"), "{screen}");
    terminal.quit();
}

/// 一轮进行中退出：先中断，会话照样存下来。
#[tokio::test(flavor = "multi_thread")]
async fn quitting_mid_turn_saves_the_session() {
    let (dir, _) = setup(vec![question()]).await;
    let terminal = Terminal::start(dir.path(), &[]);
    terminal.see("描述想做的模型");
    terminal.say("做个盒子");
    terminal.see("外形多大？");
    let screen = terminal.quit();
    assert!(screen.contains("innotitan --resume"), "{screen}");
    let terminal = Terminal::start(dir.path(), &["--resume"]);
    let screen = terminal.see("已有 1 轮");
    assert!(screen.contains("› 做个盒子") && screen.contains("已中断"), "{screen}");
    terminal.quit();
}

/// 当前目录没有模型时先问，不答应就什么都不建。
#[tokio::test(flavor = "multi_thread")]
async fn asks_before_creating_a_project_in_place() {
    let (dir, _) = setup(vec![]).await;
    let model = dir.path().join("project/main.scad");
    std::fs::remove_file(&model).unwrap();
    let mut terminal = Terminal::start(dir.path(), &[]);
    terminal.see("[y/N]");
    terminal.send("\r");
    terminal.see("没有改动");
    assert!(!terminal.child.wait().unwrap().success());
    assert!(!model.exists());

    let terminal = Terminal::start(dir.path(), &[]);
    terminal.see("[y/N]");
    terminal.send("y\r");
    terminal.see("描述想做的模型");
    assert!(model.exists());
    terminal.quit();
}

#[test]
fn refuses_to_run_without_a_terminal() {
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_innotitan")).output().unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("要在终端里运行"));
}
