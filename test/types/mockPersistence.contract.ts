import type { Mock } from 'vitest';
import type WarpKernelPort from '../../src/ports/WarpKernelPort.ts';
import type { createMockPersistence } from '../helpers/mockPorts.ts';

type Assert<Predicate extends true> = Predicate;
type FactoryOutput = ReturnType<typeof createMockPersistence>;
type FactoryOverrides = Parameters<typeof createMockPersistence>[0];
type AssertOverride<Override extends FactoryOverrides> = Override;

export type FactoryImplementsKernel = Assert<FactoryOutput extends WarpKernelPort ? true : false>;
export type FactoryHasOnlyKernelKeys = Assert<
  Exclude<keyof FactoryOutput, keyof WarpKernelPort> extends never ? true : false
>;

export type FactoryAcceptsKernelOverride = AssertOverride<{ readRef: Mock<WarpKernelPort['readRef']> }>;
// @ts-expect-error The readRef override must accept a string ref.
export type FactoryRejectsNumericRef = AssertOverride<{ readRef: Mock<(ref: number) => Promise<null>> }>;
