<p align="center">
  <img src="image.png" alt="Vanguard Protocol Holographic Matrix" width="100%">
</p>

<h1 align="center">V A N G U A R D &nbsp; P R O T O C O L</h1>

<p align="center"><em>DeepSeek-powered multi-agent strategic deliberation engine.</em></p>

<p align="center">
  <a href="#overview">Overview</a> •
  <a href="#features">Features</a> •
  <a href="#ignition">Ignition</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#personas">Personas</a> •
  <a href="#author">Author</a>
</p>

---

## ⚡ Overview

**Vanguard Protocol** summons 26 of history's greatest minds—from Sun Tzu and Nikola Tesla to Alan Turing and Diogenes of Sinope—into a real-time council deliberation. Each persona analyzes your directive through their unique intellectual lens, cross-examines peers, and converges on a final strategic verdict.

Powered exclusively by DeepSeek v4, with a cinematic Navy Blue CLI and atomic language enforcement.

---

## ⚙️ Features

- **26-Persona Council:** Strategic Power, Logic & Science, Philosophical Balance, and Disruptive Innovation categories.
- **Absolute Language Lock:** Personas are hardwired to respond in the detected language of your input via recency-biased system directives. No drift.
- **Autonomous Session Archiving:** Every deliberation is automatically saved to `logs/session_<timestamp>.txt`.
- **Cinematic Navy Blue UI:** Lacivert (#0000CD) themed terminal interface with typewriter streaming, HUD, and select highlight toggle.
- **Context-Aware Dual CTRL+C:** In-session: abort and return to menu. In-menu: clean shutdown.
- **300-Word Firewall:** Directives are capped at 300 words. Brevity is clarity.
- **Global Anti-Crash Matrix:** `uncaughtException` / `unhandledRejection` handlers prevent terminal crashes.

---

## 🚀 Ignition

**Prerequisites:**
- Node.js v18+
- DeepSeek API key

```bash
git clone https://github.com/kodkirmizi/vanguard-protocol.git
cd vanguard-protocol
npm install
```

### Via start script:
```bash
./start.sh
```

### Via npm:
```bash
npm run start
```

Set your key via the interactive `[CONNECT API]` menu or export it:
```bash
export DEEPSEEK_API_KEY=sk-your-key
```

---

## 🛡️ Architecture

The deliberation follows strict, monitored phases:

| Phase | Description |
|---|---|
| **INITIAL_BRIEF** | Personas blind-restate the problem through their lens |
| **ROUND_1** | Independent analysis — no peer outputs visible |
| **SYNTHESIS** | Coordinator merges Round 1 findings |
| **ROUND_2** | Cross-examination — personas engage each other |
| **DELIBERATION** | Dissent, novelty, and agreement scan |
| **VERDICT** | Final council synthesis |

---

## 👤 Personas

| # | Persona |
|---|---|
| 0 | Diogenes of Sinope |
| 1 | Sun Tzu |
| 2 | Niccolò Machiavelli |
| 3 | Deng Xiaoping |
| 4 | Miyamoto Musashi |
| 5 | Alexander the Great |
| 6 | Socrates |
| 7 | Linus Torvalds |
| 8 | Andrej Karpathy |
| 9 | Michio Kaku |
| 10 | John von Neumann |
| 11 | Marie Curie |
| 12 | Nikola Tesla |
| 13 | Mustafa Kemal Atatürk |
| 14 | Alan Turing |
| 15 | Marcus Aurelius |
| 16 | Confucius |
| 17 | Bruce Lee |
| 18 | Omar Khayyam |
| 19 | Budha |
| 20 | Hypatia of Alexandria |
| 21 | Leonardo da Vinci |
| 22 | Steve Jobs |
| 23 | Richard Feynman |
| 24 | Ada Lovelace |
| 25 | Hedy Lamarr |


---

## 🛡️ Security

- **API keys never logged** — masked via regex in error stacks and structured logs.
- **Shell injection sanitization** — control chars and metacharacters stripped before LLM submission.
- **Prompt injection firewall** — profanity, NSFW, jailbreak, and injection patterns detected and blocked.
- **Key validation** — active HTTP handshake to DeepSeek `/models` endpoint before saving.

---

## 👤 Author

**Caglayan Aslan** — [github.com/kodkirmizi/vanguard](https://github.com/kodkirmizi/vanguard)
