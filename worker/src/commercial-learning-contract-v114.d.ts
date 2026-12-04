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
