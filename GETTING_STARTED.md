# Getting Started — No Technical Experience Required

This guide walks you through setting up the HubSpot MCP Platform step by step. You don't need to be a developer — just follow along.

---

## What You'll Need Before Starting

- **A computer** (Mac, Windows, or Linux)
- **A HubSpot account** (Free tier works for basic skills)
- **Claude Desktop app** (or another AI tool that supports MCP)
- **About 15 minutes**

---

## Step 1: Install Node.js

Node.js is the engine that runs this project. You only need to install it once.

**Mac:**
1. Go to https://nodejs.org
2. Click the green button that says **"LTS"** (Long Term Support)
3. Open the downloaded file and follow the installer
4. When it's done, open **Terminal** (search for "Terminal" in Spotlight)

**Windows:**
1. Go to https://nodejs.org
2. Click the green button that says **"LTS"**
3. Run the installer — click Next through each step
4. When it's done, open **Command Prompt** (search for "cmd" in Start menu)

**Verify it worked** — type this in your terminal/command prompt and press Enter:
```
node --version
```
You should see something like `v20.x.x`. If you see an error, restart your terminal and try again.

---

## Step 2: Download This Project

**Option A: Using the terminal (recommended)**
```
git clone https://github.com/mehtadave/hubspot-mcp-platform.git
```

**Option B: Download as ZIP**
1. Go to https://github.com/mehtadave/hubspot-mcp-platform
2. Click the green **"Code"** button
3. Click **"Download ZIP"**
4. Unzip the downloaded file

---

## Step 3: Run the Easy Setup

Open your terminal and navigate to the project folder:

```
cd hubspot-mcp-platform
```

Then run:

```
npm run easy-setup
```

This will:
- Install everything the project needs
- Ask you for your HubSpot credentials (see Step 4)
- Test your connection
- Generate your Claude Desktop configuration

Just follow the prompts — it explains everything as it goes.

---

## Step 4: Get Your HubSpot Credentials

The setup script will ask for three things. Here's how to get them:

### 4a: Create a Private App in HubSpot

1. Log in to your HubSpot account
2. Click the **gear icon** (Settings) in the top-right corner
3. In the left sidebar, go to **Integrations** → **Private Apps**
4. Click **"Create a private app"**
5. Give it a name: `MCP Platform`
6. (Optional) Add a description: `AI agent integration`

### 4b: Set Up Permissions (Scopes)

Still on the Private App creation page:

1. Click the **"Scopes"** tab
2. Check these boxes:

**For basic CRM skills (contacts, companies, deals):**
- `crm.objects.contacts.read`
- `crm.objects.contacts.write`
- `crm.objects.companies.read`
- `crm.objects.companies.write`
- `crm.objects.deals.read`
- `crm.objects.deals.write`

**For marketing skills (emails, forms, workflows):**
- `content`
- `forms`
- `automation`

**For sales skills (pipelines, sequences):**
- `sales-email-read`
- `e-commerce`

**Tip:** If you're not sure which scopes you need, start with the CRM ones. You can always add more later.

3. Click **"Create app"** at the top right
4. You'll see a screen with your **Access Token** — copy it and save it somewhere safe

### 4c: Find Your Portal ID

1. Look at your HubSpot URL in the browser
2. It will look like: `https://app.hubspot.com/contacts/12345678/`
3. The number (e.g., `12345678`) is your **Portal ID**

### 4d: Enter Your Credentials

When the setup script asks:
- **Access Token** → paste the token from step 4b
- **Portal ID** → enter the number from step 4c

---

## Step 5: Connect to Claude Desktop

The setup script generates the configuration automatically. Here's what to do with it:

1. Open **Claude Desktop**
2. Go to **Settings** (Claude menu → Settings on Mac, or File → Settings on Windows)
3. Click **"Developer"** in the sidebar
4. Click **"Edit Config"** — this opens a JSON file
5. Replace the contents with what the setup script printed out (or copy from `claude-config.json` in the project folder)
6. Save the file
7. **Restart Claude Desktop** (quit and reopen)

After restarting, you should see a hammer icon in Claude's chat input area — that means the tools are connected.

---

## Step 6: Start Using It

Open a new chat in Claude Desktop and try these:

| What to Ask Claude | What It Does |
|---|---|
| "Show me my recent contacts" | Searches your HubSpot contacts |
| "Create a contact for jane@acme.com" | Creates a new contact |
| "Run a portal health audit" | Analyzes your entire HubSpot setup |
| "Find duplicate contacts" | Scans for duplicate records |
| "What's my ideal customer profile?" | Analyzes your closed deals to find patterns |
| "Build a cold email cadence for Q2" | Creates a multi-step email sequence |

**Important:** Some actions (like creating workflows or email campaigns) will ask for your approval before executing. This is a safety feature — the AI proposes the action, you confirm it.

---

## Troubleshooting

### "Command not found: node"
Node.js isn't installed or your terminal can't find it. Reinstall from https://nodejs.org and restart your terminal.

### "Command not found: git"
**Mac:** Open Terminal and run `xcode-select --install` — this installs Git.
**Windows:** Download Git from https://git-scm.com and install it.

### "Cannot find module" errors
Run `npm install` in the project folder to install dependencies.

### Claude doesn't show the hammer icon
- Make sure you saved the Claude Desktop config file
- Make sure you restarted Claude Desktop (fully quit and reopen)
- Check that the file path in the config points to where you downloaded this project

### "401 Unauthorized" errors
Your HubSpot Access Token may have expired or be incorrect. Go to HubSpot → Settings → Private Apps → your app → rotate the token, and update your `.env` file.

### "403 Forbidden" errors
Your Private App doesn't have the right scopes. Go to HubSpot → Settings → Private Apps → your app → Scopes tab → add the missing scopes.

### Something else not working?
Open an issue at https://github.com/mehtadave/hubspot-mcp-platform/issues with:
- What you tried to do
- The error message you saw
- Your operating system (Mac/Windows/Linux)

---

## What's Next?

- **Enable Slack integration** — manage approvals from Slack. See [docs/slack-setup.md](docs/slack-setup.md)
- **Explore all 35 skills** — see the full list in [README.md](README.md)
- **Read the technical docs** — see [docs/HubSpot_MCP_Platform_Technical_Documentation.pdf](docs/HubSpot_MCP_Platform_Technical_Documentation.pdf)
