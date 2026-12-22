# Strum

Type one request. Strum splits it, gives each part to the AI model that is best at it today, runs the parts at the same time, and gives you one finished result. If one model can do the whole thing well, it does not split.

It runs on your own computer and uses the plans you already pay for.

![Typing a request: each part is underlined with the model that will do it](docs/home.jpg)

![A run: the beam splits, and each model works in its own lane](docs/run.jpg)

![The result: the answer on the left, the finished page on the right](docs/result.jpg)

## Start it

1. Install [Node.js](https://nodejs.org) 20 or newer, if you don't have it.
2. On Windows, double-click `Strum.cmd`. On a Mac or Linux, run `strum.command`.

A window opens. There is nothing to install or build. Close the window when you are done, and Strum stops by itself after ten minutes.

## Connect your models

Open **Models and settings** and connect at least one. Press **Install**, then **Sign in**. Both open the company's own tool in a normal window, and you sign in there. Strum never sees your password.

| Model | With a plan you have | With a key (you pay for what you use) |
|---|---|---|
| Claude | Claude plan, through Claude Code | Anthropic key |
| GPT and GPT pictures | ChatGPT plan, through Codex | OpenAI key |
| Gemini and Gemini pictures | Google plan, through Antigravity (new, lightly tested, no pictures) | Gemini key |
| Grok | Grok or X Premium plan, through the Grok tool | xAI key |
| All of them | | OpenRouter key |

## Who does what

The Models and settings page shows who is best at each job, the score, and where the score comes from. Strum looks for new scores once a day. You can also choose a model for a job yourself.

The choice when this was built, 22 December 2026:

| Job | Model |
|---|---|
| Code, hard thinking | Claude Opus 5.6 |
| New web pages, writing | GPT-6.3 Astra |
| New pictures | GPT Image 2.6 Sunburst |
| Changing pictures | Nano Banana 3 (Gemini) |
| Facts from the web, reading files | Gemini 4 Neon |
| What people say on X | Grok 4.7 |

If the best one is not connected, the next best one does the job. If a model fails half way, another one takes over and Strum tells you.

## The screen

The sidebar on the left starts something new, finds old work, and shows your models. In the middle is the box where you type. The line of light above it splits into one colour for each model your request needs. During a run the same light is a timeline. When it is done, the words are on the left and the finished page or picture is on the right.

There is a dark look and a high contrast look, under Models and settings.

## Keys

- **Enter** sends, **Shift+Enter** makes a new line
- **Esc** stops a run
- **Ctrl+K** goes anywhere

## Where things are

- Finished files: the `Strum` folder in your home folder. You can change it under Models and settings, Preferences.
- Settings, saved keys and old conversations: the `.strum` folder in your home folder. Keys are plain text there, so never share that folder.

Your request goes only to the models that work on it. The window talks only to your own computer, and pages that a model makes open in a sealed frame that cannot reach the app.

## What was tested

- Tested in a real browser on Linux, against stand-ins for every company's servers: splitting, merging, pictures, stopping, trying again with another model, keyboard use, screen reader rules, and window sizes from 320 to 2560 pixels wide.
- Tested with the real Claude Code, Codex and Grok tools, also against a stand-in server.
- Seen on a real Windows computer: the app opens, and the Claude and Google plans connect.
- Not tested: full runs with real accounts, Mac, and pictures through a ChatGPT plan.

Run the tests with `npm test`.

## If you want to sell it

Using it yourself with your own plans is one thing. Offering it to other people is another: each person needs their own sign-in or key, and every company has terms for products built on its tools. Read those first.
