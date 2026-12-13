/**
 * GTP DG3-WP4 T2/T3 (safe part) — delivery provenance and the plain-fallback decision.
 *
 * Pure and **unwired**: no synthesis path calls it today, because nothing requests a
 * delivery mode (`SpeechAction.delivery` does not exist; prep §5). It fixes the contract
 * a later, qualified build follows:
 *
 * - Absent stays absent: `withDeliveryProvenance(p, null | plain)` returns `p` itself, so
 *   every provenance object, fingerprint and stored hash stays byte-identical (prep F-9:
 *   `canonicalJson` hashes an absent key as `null`, so a key is added only when non-null).
 * - A requested mode that is not qualified, or that needs a control our adapter does not
 *   send, is synthesized **plain** (today's exact request) and stamped
 *   `deliveryMode: 'fallback'` with the requested mode and the reason. Its fingerprint is
 *   the plain fingerprint, because the request is the plain request.
 * - `deliveryControlsDigest` exists only for a mapped (qualified) mode; none exists.
 *
 * The fields are a Teaching Engine-local extension of `SpeechAudioProvenance`, not a DSL
 * change: `sanitizeAudioProvenance` (`@openmaic/dsl` validate.ts) passes extra keys through,
 * so old readers are unaffected and no package version bump is needed (run decision R-181).
 */
import { createHash } from 'node:crypto';

import {
  deliveryCandidate,
  isDeliveryMode,
  isQualifiedDelivery,
  QUALIFIED_DELIVERY_ROUTES,
  type QualifiedDeliveryRoute,
} from '@/lib/audio/delivery-mapping';
import type { SpeechAudioProvenance } from '@/lib/types/action';
import { adapterSendsControl } from './expressive-capabilities';

export type DeliveryFallbackReason = 'unqualified' | 'unsupported-control' | 'provider-error';

/** Optional provenance fields; every one is absent on all audio today. */
export interface DeliveryProvenanceFields {
  /** A qualified mode id, or `'fallback'`. */
  deliveryMode?: string;
  /** Set only with `'fallback'`: the mode that was asked for. */
  deliveryRequested?: string;
  deliveryFallbackReason?: DeliveryFallbackReason;
  /** sha256 of the mapped provider fields; only for a mapped mode. */
  deliveryControlsDigest?: string;
}

export type DeliveryDecision =
  | { kind: 'plain' }
  | { kind: 'fallback'; requested: string; reason: DeliveryFallbackReason }
  | {
      kind: 'mapped';
      mode: string;
      fields: Readonly<Record<string, unknown>>;
      controlsDigest: string;
    };

export interface DeliveryRoute {
  providerId: string;
  modelId: string;
  voice: string;
  language: string | null | undefined;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(obj[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function deliveryControlsDigestOf(fields: Readonly<Record<string, unknown>>): string {
  return createHash('sha256').update(stableJson(fields), 'utf8').digest('hex');
}

/**
 * Decide how a requested delivery mode is synthesized on one exact route.
 * `qualified` exists for tests; production callers never pass it (the table is empty).
 *
 * Order: no request → plain; unknown mode, no candidate fields, or a control the adapter
 * does not send → fallback `unsupported-control` (it could never qualify on this adapter);
 * not in the qualified table → fallback `unqualified`; otherwise mapped.
 */
export function decideDelivery(
  input: DeliveryRoute & { requestedMode: string | null | undefined },
  qualified: readonly QualifiedDeliveryRoute[] = QUALIFIED_DELIVERY_ROUTES,
): DeliveryDecision {
  const requested = input.requestedMode;
  if (requested === null || requested === undefined || requested === '') return { kind: 'plain' };
  if (!isDeliveryMode(requested)) {
    return { kind: 'fallback', requested, reason: 'unsupported-control' };
  }
  const candidate = deliveryCandidate({ ...input, mode: requested });
  const supported =
    candidate?.fields != null &&
    candidate.controls.every((control) =>
      adapterSendsControl(input.providerId, input.modelId, control),
    );
  if (!supported || !candidate?.fields) {
    return { kind: 'fallback', requested, reason: 'unsupported-control' };
  }
  if (!isQualifiedDelivery({ ...input, mode: requested }, qualified)) {
    return { kind: 'fallback', requested, reason: 'unqualified' };
  }
  return {
    kind: 'mapped',
    mode: requested,
    fields: candidate.fields,
    controlsDigest: deliveryControlsDigestOf(candidate.fields),
  };
}

/**
 * A mapped request the provider refused with a non-transient 4xx is re-issued once plain
 * (prep §5.2 T3). Kept here as the rule; it has no caller until a mapped request exists.
 */
export function providerErrorFallback(
  decision: Extract<DeliveryDecision, { kind: 'mapped' }>,
): DeliveryDecision {
  return { kind: 'fallback', requested: decision.mode, reason: 'provider-error' };
}

/** The provenance fields for a decision; `{}` for plain (nothing is added). */
export function deliveryProvenanceFields(
  decision: DeliveryDecision | null | undefined,
): DeliveryProvenanceFields {
  if (!decision || decision.kind === 'plain') return {};
  if (decision.kind === 'fallback') {
    return {
      deliveryMode: 'fallback',
      deliveryRequested: decision.requested,
      deliveryFallbackReason: decision.reason,
    };
  }
  return { deliveryMode: decision.mode, deliveryControlsDigest: decision.controlsDigest };
}

/**
 * The provenance with the delivery fields added only when there are any. For no decision
 * or a plain one it returns the **same object**, so serialization and hashes are unchanged.
 */
export function withDeliveryProvenance<P extends SpeechAudioProvenance>(
  provenance: P,
  decision: DeliveryDecision | null | undefined,
): P & DeliveryProvenanceFields {
  const fields = deliveryProvenanceFields(decision);
  if (Object.keys(fields).length === 0) return provenance;
  return { ...provenance, ...fields };
}
