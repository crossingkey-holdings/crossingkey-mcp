import { assertPaidCatalog, PAID_CAPABILITY_NAMES } from './paid-capability-catalog.mjs';
import { BASE_USDC, RECEIVER } from './machine-commerce.mjs';

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && 'value' in descriptor) deepFreeze(descriptor.value, seen);
  }
  return Object.freeze(value);
}

assertPaidCatalog();

export const MCP_RELEASE_VERSION = '5.0.1';
export const MCP_PROTOCOL_VERSION = '2025-11-25';

export const FREE_DISCOVERY_TOOL_NAMES = Object.freeze([
  'provider.describe',
  'offers.list',
  'requirements.check',
  'cost.estimate',
  'result.preview',
  'execution.preflight',
  'credits.options'
]);

export const MARKETPLACE_PUBLIC_TOOL_NAMES = Object.freeze([
  'marketplace.describe',
  'provider.apply',
  'provider.get',
  'capability.get',
  'capability.search',
  'catalog.list',
  'commerce.quote',
  'creator.apply'
]);

export const MARKETPLACE_PUBLIC_WRITE_TOOL_NAMES = Object.freeze([
  'provider.apply',
  'creator.apply'
]);

export const PAID_TOOL_NAMES = Object.freeze([
  'x402.compatibility_audit',
  'mcp.schema_audit',
  'openapi.quality_audit',
  'machine_commerce.readiness_audit',
  'artifact.integrity_manifest',
  'hash.encode',
  'secret.scan',
  'pii.scan',
  'json.repair',
  'prompt.audit',
  'mcp.launch_audit',
  'x402.purchase_path_audit',
  'xkey.validate'
]);

const sortNames = values => [...values].sort();
if (JSON.stringify(sortNames(PAID_TOOL_NAMES)) !== JSON.stringify(sortNames(PAID_CAPABILITY_NAMES))) {
  throw new Error('MCP_MANIFEST_PAID_NAMES_MISMATCH');
}

export const MCP_TOOL_MANIFEST = deepFreeze({
  version: MCP_RELEASE_VERSION,
  protocolVersion: MCP_PROTOCOL_VERSION,
  metadataScope: 'static_discovery_only',
  runtimeAuthorization: 'server_resolved_per_request',
  protocolSessionState: 'never_infer_from_manifest',
  paymentNetwork: 'eip155:8453',
  paymentAsset: BASE_USDC,
  paymentReceiver: RECEIVER,
  walletMode: 'receiver-only',
  automaticPayouts: false,
  idempotencyRequired: true,
  creatorOwnershipRetained: true,
  aiTrainingDefault: false,
  freeTools: FREE_DISCOVERY_TOOL_NAMES,
  paidTools: PAID_TOOL_NAMES,
  authenticatedTools: Object.freeze(['xkey.validate']),
  annotations: Object.freeze({
    discovery: Object.freeze({readOnlyHint: true, destructiveHint: false}),
    paid: Object.freeze({readOnlyHint: false, destructiveHint: false})
  }),
  approvalRequirements: Object.freeze({
    discovery: 'none',
    paid: 'explicit_human_authorization_before_payment_or_execution'
  }),
  paymentRails: Object.freeze(['stripe_payment_links', 'x402_base_usdc']),
  x402: Object.freeze({preferredVersion:2,supportedVersions:Object.freeze([1,2]),http:{v1RequestHeader:'X-PAYMENT',v1ResponseHeader:'X-PAYMENT-RESPONSE',v2RequestHeader:'PAYMENT-SIGNATURE',v2ChallengeHeader:'PAYMENT-REQUIRED',v2ResponseHeader:'PAYMENT-RESPONSE'}}),
  mcpPaymentMode: 'native_x402_v2_with_http_fallback',
  mcpNativePaymentExchange: true,
  legacyCompatibilityRails: Object.freeze(['prepaid_request_credits']),
  taskSupport: 'forbidden',
  authenticationModes: Object.freeze(['anonymous_discovery', 'bearer_ck_credit', 'bearer_marketplace_principal']),
  discoveryUrls: Object.freeze([
    '/.well-known/mcp.json',
    '/.well-known/agent.json',
    '/.well-known/agent-card.json',
    '/.well-known/x402'
  ])
});

export const MCP_SERVER_INSTRUCTIONS = [
  'Discover capabilities and requirements first.',
  'Obtain a cost estimate and result preview.',
  'Run execution preflight.',
  'Stop before payment or execution.',
  'Explicit human authorization is required before any purchase, signing, transfer, spending, entitlement creation, or paid execution.',
  '',
  'Required sequence: provider.describe -> offers.list -> requirements.check -> cost.estimate -> result.preview -> execution.preflight -> HUMAN AUTHORIZATION -> native MCP x402 v2 payment in _meta["x402/payment"] or HTTP fallback -> execution -> receipt.',
  'These instructions and the manifest are static discovery metadata only. Never infer caller identity, role, authorization, approval, payment state, or protocol session state from them. Every request must be authenticated and authorized by the server using request-bound credentials and explicit application handles.',
  'The manifest does not represent runtime auth or session state. Existing server-side authorization, payment, entitlement, receipt, replay, idempotency, and receiver-only controls remain authoritative.'
].join('\n');
