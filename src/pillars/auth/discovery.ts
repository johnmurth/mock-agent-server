// src/pillars/auth/discovery.ts

import type { Request, Response } from "express";

/**
 * The provider discovery document.
 *
 * Served at /.well-known/agent-configuration — the path the Agent Auth
 * client SDK fetches to learn where the provider's endpoints live.
 * Without this, an SDK agent can't discover the server.
 */
export function discoveryHandler(deps: {
  issuer: string;
  executeUrl: string;
}) {
  return (_req: Request, res: Response): void => {
    res.status(200).json({
      version: "1.0-draft",
      provider_name: "mock-agent-server",
      description: "Local mock server for the Agent Auth Protocol.",
      issuer: deps.issuer,
      algorithms: ["Ed25519"],
      modes: ["delegated", "autonomous"],
      approval_methods: ["device_authorization", "ciba"],
      endpoints: {
        register: `${deps.issuer}/api/agent/register`,
        challenge: `${deps.issuer}/api/agent/challenge`,
        token: `${deps.issuer}/api/agent/token`,
        capabilities: `${deps.issuer}/api/agent/capabilities`,
        execute: deps.executeUrl,
      },
      default_location: deps.executeUrl,
    });
  };
}