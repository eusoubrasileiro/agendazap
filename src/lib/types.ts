// Types-only facade that re-exports inferred Zod types
export type { businessType, Service, Business } from "./data";
import type { Business } from "./data";

export interface AgentConfig {
  owner_id: string;         // Business owner (used for Google OAuth linkage)
  business: Business;       // Structured business config
}

// Shared calendar booking shape reused by tools
export type BookingConfig = Business["booking"];
