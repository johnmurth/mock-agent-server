# Mock Agent Server

> Stop burning LLM and cloud credits testing your web agents. Run this locally, for free.

A local, zero-config mock server for the **Agent Auth Protocol**. It lets you test an AI agent's authentication, capability execution, wallet payments, and inventory bookings — end to end — against a real HTTP server, with no production credentials, no real transactions, and no API bills.

```bash
git clone https://github.com/johnmurth/mock-agent-server.git
cd mock-agent-server
npm install
npm run dev
# → running at http://localhost:8080