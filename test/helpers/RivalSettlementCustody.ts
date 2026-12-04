import { getDefaultRuntimeHostNodePorts } from '../../src/application/RuntimeHostNodeDefaults.ts';
import type { CustodyTransition } from '../../src/domain/services/custody/CustodyOutcome.ts';
import ObservationCustodyPage from '../../src/domain/services/custody/ObservationCustodyPage.ts';
import type ObservationCustodyIdentity from '../../src/domain/services/custody/ObservationCustodyIdentity.ts';
import ObservationReceiptCore from '../../src/domain/services/custody/ObservationReceiptCore.ts';
import ObservationRecord from '../../src/domain/services/custody/ObservationRecord.ts';
import ObservationSettlementPage from '../../src/domain/services/custody/ObservationSettlementPage.ts';
import { digestOf } from '../../src/domain/services/custody/observationDigestOf.ts';
import { textDecode, textEncode } from '../../src/domain/utils/bytes.ts';
import ObservationCustodyCborCodec from '../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import type ObservationCustodyPort from '../../src/ports/ObservationCustodyPort.ts';
import FaultingObservationCustody from './FaultingObservationCustody.ts';

/**
 * Real custody, where another writer settles the first attempt to settle before it does: the
 * same attempt, with a core that names `rival` as its writer. The attempt's own settle then
 * reaches custody, and custody refuses it as a real conflict, since it already holds that core.
 */
export default class RivalSettlementCustody extends FaultingObservationCustody {
  readonly #rival: string;
  readonly #codec = new ObservationCustodyCborCodec(getDefaultRuntimeHostNodePorts().codec);
  #settled = false;

  constructor(custody: ObservationCustodyPort, rival: string) {
    super(custody);
    this.#rival = rival;
  }

  override async settle(identity: ObservationCustodyIdentity, page: ObservationCustodyPage): Promise<CustodyTransition> {
    if (!this.#settled) {
      this.#settled = true;
      await super.settle(identity, await this.#rivalPage(page));
    }
    return await super.settle(identity, page);
  }

  async #rivalPage(page: ObservationCustodyPage): Promise<ObservationCustodyPage> {
    const settlement = this.#decoded(this.#codec.decodeSettlementPage(page.record()), ObservationSettlementPage);
    const core = this.#decoded(this.#codec.decodeCore(settlement.core()), ObservationReceiptCore);
    const record = this.#decoded(this.#codec.decodeRecord(settlement.record()), ObservationRecord);
    const outcome = textDecode(core.outcome()).replace(/"writer":"[^"]*"/u, `"writer":"${this.#rival}"`);
    const rivalCore = this.#codec.encodeCore(new ObservationReceiptCore({ family: core.family, variant: core.variant, outcome: textEncode(outcome) }));
    const rivalRecord = new ObservationRecord({
      preparation: record.preparation, support: record.support, publication: record.publication,
      core: await digestOf(getDefaultRuntimeHostNodePorts().crypto, rivalCore),
    });
    const bytes = this.#codec.encodeSettlementPage(new ObservationSettlementPage(this.#codec.encodeRecord(rivalRecord), rivalCore));
    return new ObservationCustodyPage(bytes, page.roots);
  }

  #decoded<T extends object>(value: object, type: new (...args: never[]) => T): T {
    if (!(value instanceof type)) {
      throw new Error(`Expected a settlement page holding ${type.name}`);
    }
    return value;
  }
}
