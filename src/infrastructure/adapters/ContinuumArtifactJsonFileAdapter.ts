import { readFile } from 'node:fs/promises';

import type ContinuumArtifactDescriptor from '../../domain/continuum/ContinuumArtifactDescriptor.ts';
import ContinuumArtifactIngestionPolicy from '../../domain/continuum/ContinuumArtifactIngestionPolicy.ts';
import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import ContinuumArtifactAuthorityError from '../../domain/errors/ContinuumArtifactAuthorityError.ts';
import type { ContinuumArtifactJsonLoadContext } from './ContinuumArtifactJsonLoadContext.ts';
import { admitContinuumArtifactJson } from './continuumArtifactJsonParser.ts';

export type { ContinuumArtifactJsonLoadContext } from './ContinuumArtifactJsonLoadContext.ts';

/** Loads Continuum artifact descriptors from JSON files at the adapter edge. */
export default class ContinuumArtifactJsonFileAdapter {
  private readonly policy: ContinuumArtifactIngestionPolicy;

  constructor(policy: ContinuumArtifactIngestionPolicy = new ContinuumArtifactIngestionPolicy()) {
    this.policy = policy;
  }

  /** Reads an artifact and returns its admission; storage and validation failures reject. */
  async admitFile(
    path: string,
    context: ContinuumArtifactJsonLoadContext,
  ): Promise<ContinuumArtifactDescriptor | ContinuumArtifactAuthorityError> {
    const raw = await readFile(path, 'utf8');
    return this.admitString(raw, context);
  }

  /** Returns the admission for artifact JSON text; invalid input throws. */
  admitString(raw: string, context: ContinuumArtifactJsonLoadContext): ContinuumArtifactDescriptor | ContinuumArtifactAuthorityError {
    return admitContinuumArtifactJson(raw, context, this.policy);
  }

  /** Reads and ingests a generated artifact descriptor from disk, rejecting on a refusal. */
  async loadFile(
    path: string,
    context: ContinuumArtifactJsonLoadContext,
  ): Promise<ContinuumArtifactDescriptor> {
    const raw = await readFile(path, 'utf8');
    return this.loadString(raw, context);
  }

  /** Ingests a generated artifact descriptor from JSON text, throwing on a refusal. */
  loadString(raw: string, context: ContinuumArtifactJsonLoadContext): ContinuumArtifactDescriptor {
    const admission = this.admitString(raw, context);
    if (admission instanceof ContinuumArtifactAuthorityError) {
      throw new AdapterValidationError(admission.message);
    }
    return admission;
  }
}
