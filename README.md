<p align="center"><img src="assets/logo.png" width="128" alt="The Strum logo: an S made of four coloured lanes"></p>

# Strum

**Type one request. Strum gives each part to the AI model that is best at it, runs the parts at the same time, and hands you one finished result.**

Strum is a small Windows app for Claude, GPT, Gemini and Grok. It uses the plans you already pay for, or your own keys. If one model can do the whole thing well, it does not split. You need Windows 11, Microsoft Edge or Google Chrome, and at least one of those plans or keys.

Made by **[HisokaDrip](https://github.com/HisokaDrip)**, who also made [OptiToggle](https://github.com/HisokaDrip/OptiToggle) and [RigTune](https://github.com/HisokaDrip/RigTune).

## Download

**[Get strum.exe from the latest release](https://github.com/HisokaDrip/Strum/releases/latest)**. It is one file of about 9 MB. There is nothing to install.

## Screenshots

All pictures show sample data and made-up keys.

**You type, and each part is underlined in the colour of the model that will do it**
![A request with four parts, split between Claude, GPT and Grok](assets/home.png)

**The parts run at the same time, each on its own line**
![A run with five models working side by side](assets/run.png)

**The answer is on the left, the finished page on the right**
![The finished page with a poster, a countdown and the set times](assets/result.png)

**Connect a plan, a key, or both**
![The page where you connect Claude, GPT, Gemini and Grok](assets/models.png)

**See who is best at each job, with the source, or choose yourself**
![A list of jobs with the best model, its score and where the score comes from](assets/jobs.png)

## What it does

- **Splits a request only when that helps**, and shows you the split before you press Send.
- **Runs the parts side by side** and shows every answer while it is being written.
- **Takes over.** If a model fails half way, the next best one continues, and Strum tells you.
- **Joins the parts** into one answer, page or set of files. A second model can check the result first, if you want.
- **Looks for new scores once a day**, so the choice of the best model stays fresh. You can also pick a model for a job yourself.
- **Keeps your work on your computer.** The window talks only to your own PC. Your request goes only to the models that work on it. Pages that a model makes open in a sealed frame that cannot reach the app.

## How to use it

1. Double-click `strum.exe`. The app is not signed, so Windows may say **"Windows protected your PC"** and **"Unknown publisher"**. Press **More info**, then **Run anyway**. Every release shows a SHA-256, a kind of fingerprint, so you can check that you have the same file.
2. Open **Models and settings** and connect at least one model. For a plan, press **Install**, then **Sign in**. Both open the company's own tool, and Strum never sees your password.
3. Type what you want and press **Enter**.

| Model | With a plan you have | With a key (you pay for what you use) |
|---|---|---|
| Claude | Claude plan, through Claude Code | Anthropic key |
| GPT and GPT pictures | ChatGPT plan, through Codex | OpenAI key |
| Gemini and Gemini pictures | Google plan, through Antigravity (new, lightly tested, no pictures) | Gemini key |
| Grok | Grok or X Premium plan, through the Grok tool | xAI key |
| All of them | | OpenRouter key |

**Keys:** **Enter** sends, **Shift+Enter** makes a new line, **Esc** stops a run, **Ctrl+K** goes anywhere.

**Your files:** finished work is in the `Strum` folder in your home folder. Settings, saved keys and old conversations are in the `.strum` folder there. Keys are plain text in it, so never share that folder.

When you close the window, Strum stops by itself after ten minutes.

## From Node.js to Rust

Version 1 needed Node.js. Version 2 has the same screen and the same data, but everything behind the screen is new and written in Rust. Measured on one Windows 11 PC, with stand-in models:

| | Version 1, Node.js | Version 2, Rust |
|---|---|---|
| From start to the first page (middle of 15 starts) | 120 ms | 26 ms |
| Memory when idle | 62 MB | 13 MB |
| Memory after ten runs | 75 MB | 15 MB |
| Size | 96 MB, with Node.js | 8.7 MB |

This is the program behind the window. The window itself is Edge or Chrome and uses its own memory, the same as before. The AI models are not faster.

## Problems faced and how they were fixed

- **Deleted conversations could come back.** If you deleted a conversation while a run was still saving it, the late save wrote it again. Now all saves go through one line, one at a time, and a deleted conversation stays deleted.
- **Two versions could have disagreed.** Choosing the right model takes many small rules. Before the rewrite, the old version answered 140 prompts and went through 24 full situations, and the results were saved. The tests play them again in Rust and compare every plan, request, file and saved conversation.
- **Some model replies could crash or freeze a run.** Pictures with certain names (`x-3.png`, `x.png`, `x.png`) sent version 1 into an endless loop, and a plan with a job called "constructor" crashed it. Both are fixed.
- **Stop has to end everything.** On Windows, the tools often start helper programs that keep going after the tool is closed. Strum now puts each tool and all its helpers in one group, called a Job Object, and ends the group at once.
- **The first exe contained a private folder name.** Rust writes the folders of the build computer into the program. The release is now built from a clean copy in a neutral folder, and searched before it is published.

## What was tested

- 77 automatic tests on Windows 11, against stand-ins for every company's servers: splitting, joining, pictures, stopping, taking over, saving, security and starting twice.
- The real Claude Code tool, also against a stand-in server: answers, pictures and stopping.
- The window in real Microsoft Edge, side by side with version 1: the words on the screen are the same.
- **Not tested:** full runs with real accounts, the real Codex and Grok tools with version 2, Antigravity, Windows 10, Mac and Linux.

## Build it and test it

You need [Rust](https://rustup.rs) with the Visual Studio C++ build tools. The tests also need [Node.js](https://nodejs.org) 20 or newer, because the stand-in servers are written in it.

```powershell
cargo build --release
cargo test
```

The program is then in `target\release\strum.exe`. The screen is in `app/`, and the program behind it is in `src/`. The older Node.js version is still here too, in `server/`, `bin/` and `app/engine/`. `Strum.cmd` starts it.

## Other people's work

Strum uses open source libraries. They are listed in [THIRD-PARTY.md](THIRD-PARTY.md) and [THIRD-PARTY-RUST.txt](THIRD-PARTY-RUST.txt). Claude, GPT, Gemini and Grok belong to their companies. Strum is not made or approved by them. If you want to offer it to other people, read each company's terms first.
