import {
  type BusinessDate,
  type BusinessId,
  type EventId,
  type IsoTimestamp,
  type StoreId,
  type TillId,
  type UserId,
} from '../catalog/types.js';
import { type EventType, type PayloadByType, type UnsealedEvent } from './events.js';

export interface EnvelopeArgs {
  eventId: EventId;
  businessId: BusinessId;
  storeId: StoreId;
  tillId: TillId;
  occurredAt: IsoTimestamp;
  businessDate: BusinessDate;
  actorId: UserId;
  training: boolean;
}

export const makeEvent = <T extends EventType>(
  type: T,
  payload: PayloadByType[T],
  env: EnvelopeArgs,
): UnsealedEvent => ({ ...env, type, schemaVersion: 1, payload }) as UnsealedEvent;
