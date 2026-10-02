import { normalizeCustomerNumber } from './customerNumbers.ts';
import type { AgentProfile } from '../types';

export function validateAgentProfile(profile: AgentProfile): AgentProfile {
  const cleaned = Object.fromEntries(Object.entries(profile).map(([key, value]) => [key, value.trim()])) as unknown as AgentProfile;
  if (!cleaned.agentName || !cleaned.companyName || !cleaned.storeName) throw new Error('Enter the agent name, company name and shop name.');
  const phone = normalizeCustomerNumber(cleaned.agentPhone);
  if (!phone) throw new Error('Enter a valid Ghana agent phone number.');
  if (cleaned.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned.email)) throw new Error('Enter a valid email address or leave it blank.');
  if (Object.values(cleaned).some(value => value.length > 250)) throw new Error('Keep each detail under 250 characters.');
  return { ...cleaned, agentPhone: phone };
}
