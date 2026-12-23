import OperationPolicyPort, { type OperationPolicyExecuteOptions } from '../ports/OperationPolicyPort.ts';

/** Operation policy that loads its implementation on first use, and only once (#1270). */
export default class LazyOperationPolicy extends OperationPolicyPort {
  readonly #load: () => Promise<OperationPolicyPort>;
  #policy: Promise<OperationPolicyPort> | null = null;

  constructor(load: () => Promise<OperationPolicyPort>) {
    super();
    this.#load = load;
  }

  override async execute<T>(
    operation: (signal?: AbortSignal) => Promise<T>,
    options?: OperationPolicyExecuteOptions,
  ): Promise<T> {
    const policy = await this.#resolve();
    return await policy.execute(operation, options);
  }

  override async stream<T>(
    operation: (signal?: AbortSignal) => Promise<AsyncIterable<T>>,
    options?: OperationPolicyExecuteOptions,
  ): Promise<AsyncIterable<T>> {
    const policy = await this.#resolve();
    return await policy.stream(operation, options);
  }

  #resolve(): Promise<OperationPolicyPort> {
    this.#policy ??= this.#load();
    return this.#policy;
  }
}
