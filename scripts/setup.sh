#!/usr/bin/env bash
set -euo pipefail

echo "============================================"
echo "  HubSpot MCP Platform — Setup"
echo "============================================"
echo ""

# 1. Check Node.js version
REQUIRED_NODE=20
if ! command -v node &> /dev/null; then
  echo "❌ Node.js is not installed. Please install Node.js >= $REQUIRED_NODE."
  echo "   https://nodejs.org/"
  exit 1
fi

NODE_VERSION=$(node -v | sed 's/v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt "$REQUIRED_NODE" ]; then
  echo "❌ Node.js $REQUIRED_NODE+ required. Found: $(node -v)"
  exit 1
fi
echo "✓ Node.js $(node -v)"

# 2. Install dependencies
echo ""
echo "Installing dependencies..."
npm install
echo "✓ Dependencies installed"

# 3. Set up environment
if [ ! -f .env ]; then
  cp .env.example .env
  echo "✓ Created .env from .env.example — please fill in your HubSpot credentials"
else
  echo "✓ .env already exists"
fi

# 4. Check HubSpot CLI
echo ""
if command -v hs &> /dev/null; then
  echo "✓ HubSpot CLI installed ($(hs --version 2>/dev/null || echo 'version unknown'))"
else
  echo "⚠ HubSpot CLI not found."
  read -p "  Install it now? (y/N) " -n 1 -r
  echo
  if [[ $REPLY =~ ^[Yy]$ ]]; then
    npm install -g @hubspot/cli
    echo "✓ HubSpot CLI installed"
    echo "  Run 'hs init' to authenticate with your HubSpot portal."
  else
    echo "  You can install it later: npm install -g @hubspot/cli"
  fi
fi

# 5. Create logs directory
mkdir -p logs
echo "✓ Logs directory ready"

# 6. TypeScript check
echo ""
echo "Checking TypeScript..."
npx tsc --noEmit 2>/dev/null && echo "✓ TypeScript compiles cleanly" || echo "⚠ TypeScript has errors (run 'npx tsc --noEmit' for details)"

# 7. Done
echo ""
echo "============================================"
echo "  Setup complete!"
echo "============================================"
echo ""
echo "Next steps:"
echo "  1. Edit .env with your HubSpot OAuth credentials"
echo "  2. Run 'npm run dev' to start the MCP server"
echo "  3. Connect from your IDE or AI agent"
echo ""
echo "For full documentation, see docs/setup.md"
