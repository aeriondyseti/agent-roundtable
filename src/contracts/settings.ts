/** Room delivery policy. Persisted eligibility on existing deliveries is not reset by edits. */
export interface DeliverySettings {
  deliveryHoldMs: number;
  batchHeld: boolean;
  batchMaxHoldMs: number;
  /** Warn the others when an agent reaches this percentage of the size at which it compacts; 0 is off (013.03). */
  compactionWarningPercent: number;
}

/** null removes the saved key; omission leaves it unchanged. */
export type DeliverySettingsPatch = {
  [K in keyof DeliverySettings]?: DeliverySettings[K] | null;
};

export interface RoomSettingsView {
  problem?: {source:'file';code:string;message:string;fallback:'last_good'|'defaults'};
  defaults: DeliverySettings;
  /** Defaults merged with the room file, before environment overrides. */
  configured: DeliverySettings;
  effective: DeliverySettings;
  /** Edits to these keys are saved, but do not change their effective values. */
  overridden: Array<keyof DeliverySettings>;
}
