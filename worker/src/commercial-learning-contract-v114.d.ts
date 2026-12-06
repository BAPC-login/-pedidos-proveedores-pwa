/** Candidate versioned contracts. Monetary document components are integer CLP;
 * unit values are decimal CLP; receipt quantities are physical units.
 * Authority: Compras owns acquisition-cost observations; SII owns fiscal truth;
 * Finance owns tax recoverability and accounting; Inventory owns valuation.
 */
export type CommercialScopeV1 = {tenantId:string;buyerRut:string;supplierRut:string;brandId?:string|null;locationId?:string|null;contractId?:string|null;distributionCenterId?:string|null};
export type CommercialChargeKindV1 = 'freight'|'discount'|'surcharge';
export type CommercialSkillStateV1 = 'unknown'|'inferred'|'validated'|'automated'|'in_review'|'obsolete';
export type CommercialBasisV1 = 'equal'|'quantity'|'boxes'|'units'|'net'|'weight'|'volume';
export type CommercialModelV1 =
 | {version:1;type:'proportional';basis:CommercialBasisV1; complexity?:number}
 | {version:1;type:'fixed_order';basis:CommercialBasisV1;rate:number;complexity?:number}
 | {version:1;type:'fixed_rate';basis:'quantity'|'boxes'|'units';rate:number;complexity?:number}
 | {version:1;type:'group_rate';group:'sku'|'format'|'category'|'logistics';basis:'quantity'|'boxes'|'units';rates:Record<string,number>;complexity?:number}
 | {version:1;type:'order_plus_unit';base:number;rate:number;complexity?:number};
export type TaxComponentsClpV1 = Record<string,number>;
export type CommercialSkillRefV1 = {id:string;version:number};
export type AcquisitionCostConfirmedV1 = {
 eventType:'procurement.acquisition_cost.confirmed.v1';version:1;eventId:string;occurredAt:string;
 scope:CommercialScopeV1;receiptId:string;receiptRevision:number;documentIdentity:string;sourceHash:string;
 fiscalLineId:string;productId:string;receivedPhysicalUnits:number;
 recommendedGrossUnitClp:number;confirmedGrossUnitClp:number;
 documentLinePhysicalUnits:number;documentLineNetClp:number;documentLineTaxesClp:TaxComponentsClpV1;
 documentLineChargeAllocations:readonly {chargeId:string;kind:CommercialChargeKindV1;netClp:number;taxes:TaxComponentsClpV1}[];
 documentLineGrossClp:number;ruleRefs:Record<string,CommercialSkillRefV1>;
 accountingCostClp:null;taxRecoverability:'not_determined_by_procurement';
};

/** Server-verified linkage; never inferred from invoice count or supplied directly by client. */
export type CommercialOrderLineLinkV1 = {
 scope:CommercialScopeV1;documentId:string;sourceHash:string;lineId:string;
 orderId:string;productId:string;physicalUnits:number;
};
export type CommercialReceiptAttributionV1 = {
 version:1;sequence:number;scope:CommercialScopeV1;documentId:string;sourceHash:string;
 lineId:string;receiptId:string;receiptRevision:number;orderId:string;productId:string;
 physicalUnits:number;allocated:{
  merchandise:{netClp:number;taxes:TaxComponentsClpV1};
  charges:readonly {chargeId:string;kind:CommercialChargeKindV1;netClp:number;taxes:TaxComponentsClpV1}[];
  netClp:number;taxes:TaxComponentsClpV1;grossClp:number;
 };accountingCostClp:null;
};
export type CommercialAttributionDecisionV1 = {
 status:'attributed'|'replayed';snapshot:CommercialReceiptAttributionV1;
 remainingPhysicalUnits:number;expectedLedgerSequence:number;
};
/** Read-only proposal; no approval, mutation, polling or direct publication. */
export type CommercialLearningPlanV1 = {
 version:1;scope:CommercialScopeV1;kind:CommercialChargeKindV1;evidenceRef:string;sourceHash:string;
 action:'review_existing_rule'|'propose_for_review'|'retain_hypothesis'|'retain_evidence';
 proposal:null|{scope:CommercialScopeV1;kind:CommercialChargeKindV1;documentRefs:string[]};
 automaticMutation:false;
};
export type CommercialMetricCountV1 = {count:number;ids:string[]};
export type CommercialMetricsV1 = {
 version:1;coverage:'authorized_input_window_only';scope:Omit<CommercialScopeV1,'supplierRut'>;
 providersLearned:CommercialMetricCountV1;providersPending:CommercialMetricCountV1;
 skillsActive:CommercialMetricCountV1;skillsInReview:CommercialMetricCountV1;
 documentsAutomatic:CommercialMetricCountV1;documentsHumanReview:CommercialMetricCountV1;
 corrections:CommercialMetricCountV1;correctionRate:number|null;validatedObservationCount:number;
 validatedMaeClp:number|null;tariffChanges:CommercialMetricCountV1;
 processing:{samples:number;p50Ms:number|null;p95Ms:number|null;p99Ms:number|null};
 manualTimeSavedMs:null;denominators:{providers:number;skills:number;documents:number;observations:number};
};
