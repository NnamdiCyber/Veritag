import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import pg from "pg";
import { runDatabaseMigrations, type MigrationResult } from "./migrate.js";

export interface BrandRecord {
  address: string;
  admin: string;
  domain: string;
  verified: boolean;
  createdAt: string;
}

export interface BatchRecord {
  brand: string;
  batchId: string;
  merkleRoot: string;
  warrantyMonths: number;
  productMetaHash: string;
  unitCount: number;
  recalled: boolean;
  recallReasonHash: string | null;
  createdAt: string;
}

export interface BatchUnitProvisionRecord {
  unitId: string;
  brand: string;
  batchId: string;
  serial: string;
  serialHash: string;
  secretHash: string;
  encryptedSecret: string | null;
  proof: string[];
  exportedAt: string | null;
}

export interface UnitRecord {
  unitId: string;
  brand: string;
  batchId: string;
  owner: string;
  status: "Active" | "Flagged" | "Recalled" | "Retired";
  activatedAt: number;
  warrantyExpiry: number;
  claimsUsed: number;
  duplicateAttempts: number;
  scanCount: number;
}

export interface UnitEventRecord {
  id: string;
  unitId: string | null;
  brand: string | null;
  batchId: string | null;
  type: string;
  data: Record<string, unknown>;
  ledger: number;
  txHash: string;
  finalized: boolean;
  createdAt: string;
}

export interface ClaimRecord {
  unitId: string;
  claimId: number;
  serviceCenter: string;
  outcome: "Pending" | "Approved" | "Rejected" | "Repaired" | "Replaced";
  reportHash: string;
  filedAt: number;
  resolvedAt: number | null;
}

export interface FileMetadataRecord {
  hash: string;
  uploader: string;
  mime: string;
  size: number;
  storageKey: string;
  createdAt: string;
}

export interface TransferOfferCache {
  unitId: string;
  codeHash: string;
  expiresAt: number;
}

export interface PasskeyWalletRecord {
  credentialId: string;
  walletAddress: string;
  publicKeyHex: string;
  saltHex: string;
  recoveryAddress: string | null;
  deployed: boolean;
  createdAt: string;
}

export interface ProvenanceEdgeRecord {
  id: string;
  unitId: string;
  fromNode: string;
  toNode: string;
  transitionType: string;
  txHash: string;
  blockTime: string;
}

export interface ProvenanceGraph {
  unitId: string;
  nodes: Array<{ id: string; label: string }>;
  edges: ProvenanceEdgeRecord[];
}

export interface ActivateUnitInput {
  unit: UnitRecord;
  txHash: string;
  ledger: number;
  createdAt: string;
  duplicateCaller: string;
}

export type ActivateUnitResult =
  | { activated: true; unit: UnitRecord }
  | { activated: false; unit: UnitRecord; duplicateAttempts: number };

export interface RedeemTransferOfferInput {
  unitId: string;
  newOwner: string;
  codeHash: string;
  nowSec: number;
  txHash: string;
  ledger: number;
  createdAt: string;
}

export type RedeemTransferOfferResult =
  | {
      ok: true;
      unitId: string;
      from: string;
      to: string;
      warrantyExpiry: number;
    }
  | {
      ok: false;
      status: 400 | 404 | 409 | 410;
      error: string;
    };

export interface CreateClaimInput {
  unitId: string;
  caller: string;
  serviceCenter: string;
  nowSec: number;
  txHash: string;
  ledger: number;
  createdAt: string;
}

export type CreateClaimResult =
  | { ok: true; unitId: string; claimId: number; outcome: "Pending" }
  | { ok: false; status: 403 | 404 | 409; error: string };

export interface ResolveClaimInput {
  unitId: string;
  claimId: number;
  caller: string;
  outcome: "Approved" | "Rejected" | "Repaired" | "Replaced";
  reportHash: string;
  resolvedAt: number;
  txHash: string;
  ledger: number;
  createdAt: string;
}

export type ResolveClaimResult =
  | {
      ok: true;
      unitId: string;
      claimId: number;
      outcome: "Approved" | "Rejected" | "Repaired" | "Replaced";
      reportHash: string;
      resolvedAt: number;
    }
  | { ok: false; status: 403 | 404 | 409; error: string };

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function buildProvenanceGraph(unitId: string, edges: ProvenanceEdgeRecord[]): ProvenanceGraph {
  const nodeIds = new Set<string>();
  for (const edge of edges) {
    if (edge.fromNode) nodeIds.add(edge.fromNode);
    if (edge.toNode) nodeIds.add(edge.toNode);
  }
  const nodes = [...nodeIds].map((id) => ({ id, label: id }));
  return { unitId, nodes, edges };
}

export interface Repository {
  upsertBrand(brand: BrandRecord): Promise<void>;
  getBrand(address: string): Promise<BrandRecord | null>;
  setServiceCenter(brand: string, serviceCenter: string, authorized: boolean): Promise<void>;
  isServiceCenter(brand: string, serviceCenter: string): Promise<boolean>;
  listBrandServiceCenters(brand: string): Promise<string[]>;

  insertBatch(batch: BatchRecord, units: BatchUnitProvisionRecord[]): Promise<void>;
  getBatch(brand: string, batchId: string): Promise<BatchRecord | null>;
  listBrandBatches(brand: string): Promise<BatchRecord[]>;
  listAllBatches(): Promise<BatchRecord[]>;
  getBatchUnits(brand: string, batchId: string): Promise<BatchUnitProvisionRecord[]>;
  getBatchUnitBySerialHash(
    brand: string,
    batchId: string,
    serialHash: string,
  ): Promise<BatchUnitProvisionRecord | null>;
  purgeBatchSecrets(brand: string, batchId: string): Promise<void>;
  markBatchRecalled(brand: string, batchId: string, reasonHash: string): Promise<void>;

  upsertUnit(unit: UnitRecord): Promise<void>;
  getUnit(unitId: string): Promise<UnitRecord | null>;
  listOwnerUnits(owner: string): Promise<UnitRecord[]>;
  listAllUnits(): Promise<UnitRecord[]>;
  recordScan(unitId: string, ipHash: string, uaHash: string): Promise<number>;

  appendEvent(event: UnitEventRecord): Promise<void>;
  getUnitEvents(unitId: string): Promise<UnitEventRecord[]>;

  setTransferOffer(offer: TransferOfferCache): Promise<void>;
  getTransferOffer(unitId: string): Promise<TransferOfferCache | null>;
  deleteTransferOffer(unitId: string): Promise<void>;

  upsertClaim(claim: ClaimRecord): Promise<void>;
  getClaim(unitId: string, claimId: number): Promise<ClaimRecord | null>;
  listUnitClaims(unitId: string): Promise<ClaimRecord[]>;
  listServiceCenterClaims(serviceCenter: string): Promise<ClaimRecord[]>;

  saveFileMetadata(file: FileMetadataRecord): Promise<void>;
  getFileMetadata(hash: string): Promise<FileMetadataRecord | null>;

  upsertPasskeyWallet(wallet: PasskeyWalletRecord): Promise<void>;
  getPasskeyWallet(credentialId: string): Promise<PasskeyWalletRecord | null>;
  getPasskeyWalletByAddress(walletAddress: string): Promise<PasskeyWalletRecord | null>;

  getProvenanceGraph(unitId: string): Promise<ProvenanceGraph>;

  activateUnitAtomically(input: ActivateUnitInput): Promise<ActivateUnitResult>;
  redeemTransferOfferAtomically(input: RedeemTransferOfferInput): Promise<RedeemTransferOfferResult>;
  createClaimAtomically(input: CreateClaimInput): Promise<CreateClaimResult>;
  resolveClaimAtomically(input: ResolveClaimInput): Promise<ResolveClaimResult>;
}

export class InMemoryRepository implements Repository {
  protected readonly brands = new Map<string, BrandRecord>();
  protected readonly serviceCenters = new Set<string>();
  protected readonly batches = new Map<string, BatchRecord>();
  protected readonly batchUnits = new Map<string, BatchUnitProvisionRecord>();
  protected readonly units = new Map<string, UnitRecord>();
  protected readonly events = new Map<string, UnitEventRecord>();
  protected readonly offers = new Map<string, TransferOfferCache>();
  protected readonly claims = new Map<string, ClaimRecord>();
  protected readonly files = new Map<string, FileMetadataRecord>();
  protected readonly scans = new Map<string, number>();
  protected readonly passkeyWallets = new Map<string, PasskeyWalletRecord>();
  protected readonly provenanceEdges = new Map<string, ProvenanceEdgeRecord>();

  async upsertBrand(brand: BrandRecord): Promise<void> {
    this.brands.set(brand.address, { ...brand });
  }

  async getBrand(address: string): Promise<BrandRecord | null> {
    return this.brands.get(address) ?? null;
  }

  async setServiceCenter(brand: string, serviceCenter: string, authorized: boolean): Promise<void> {
    const key = `${brand}:${serviceCenter}`;
    if (authorized) {
      this.serviceCenters.add(key);
    } else {
      this.serviceCenters.delete(key);
    }
  }

  async isServiceCenter(brand: string, serviceCenter: string): Promise<boolean> {
    return this.serviceCenters.has(`${brand}:${serviceCenter}`);
  }

  async listBrandServiceCenters(brand: string): Promise<string[]> {
    const prefix = `${brand}:`;
    return [...this.serviceCenters]
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length));
  }

  async insertBatch(batch: BatchRecord, units: BatchUnitProvisionRecord[]): Promise<void> {
    const key = `${batch.brand}:${batch.batchId}`;
    if (this.batches.has(key)) {
      throw new Error("BatchExists");
    }
    this.batches.set(key, { ...batch });
    for (const u of units) {
      this.batchUnits.set(u.unitId, { ...u, proof: [...u.proof] });
    }
  }

  async getBatch(brand: string, batchId: string): Promise<BatchRecord | null> {
    return this.batches.get(`${brand}:${batchId}`) ?? null;
  }

  async listBrandBatches(brand: string): Promise<BatchRecord[]> {
    return [...this.batches.values()].filter((b) => b.brand === brand);
  }

  async listAllBatches(): Promise<BatchRecord[]> {
    return [...this.batches.values()];
  }

  async getBatchUnits(brand: string, batchId: string): Promise<BatchUnitProvisionRecord[]> {
    return [...this.batchUnits.values()].filter(
      (u) => u.brand === brand && u.batchId === batchId,
    );
  }

  async getBatchUnitBySerialHash(
    brand: string,
    batchId: string,
    serialHash: string,
  ): Promise<BatchUnitProvisionRecord | null> {
    for (const u of this.batchUnits.values()) {
      if (u.brand === brand && u.batchId === batchId && u.serialHash === serialHash) {
        return u;
      }
    }
    return null;
  }

  async purgeBatchSecrets(brand: string, batchId: string): Promise<void> {
    const now = new Date().toISOString();
    for (const [id, u] of this.batchUnits.entries()) {
      if (u.brand === brand && u.batchId === batchId) {
        this.batchUnits.set(id, { ...u, encryptedSecret: null, exportedAt: now });
      }
    }
  }

  async markBatchRecalled(brand: string, batchId: string, reasonHash: string): Promise<void> {
    const key = `${brand}:${batchId}`;
    const existing = this.batches.get(key);
    if (existing) {
      this.batches.set(key, { ...existing, recalled: true, recallReasonHash: reasonHash });
    }
    for (const [uid, unit] of this.units.entries()) {
      if (unit.brand === brand && unit.batchId === batchId && unit.status === "Active") {
        this.units.set(uid, { ...unit, status: "Recalled" });
      }
    }
  }

  async upsertUnit(unit: UnitRecord): Promise<void> {
    const currentScans = this.scans.get(unit.unitId) ?? unit.scanCount;
    this.units.set(unit.unitId, { ...unit, scanCount: currentScans });
  }

  async getUnit(unitId: string): Promise<UnitRecord | null> {
    const u = this.units.get(unitId);
    if (!u) return null;
    return { ...u, scanCount: this.scans.get(unitId) ?? u.scanCount };
  }

  async listOwnerUnits(owner: string): Promise<UnitRecord[]> {
    return [...this.units.values()].filter((u) => u.owner === owner);
  }

  async listAllUnits(): Promise<UnitRecord[]> {
    return [...this.units.values()];
  }

  async recordScan(unitId: string, _ipHash: string, _uaHash: string): Promise<number> {
    const next = (this.scans.get(unitId) ?? 0) + 1;
    this.scans.set(unitId, next);
    const existing = this.units.get(unitId);
    if (existing) {
      this.units.set(unitId, { ...existing, scanCount: next });
    }
    return next;
  }

  async appendEvent(event: UnitEventRecord): Promise<void> {
    this.events.set(event.id, { ...event });
    if (event.unitId) {
      if (event.type === "unit_activated") {
        this.provenanceEdges.set(`${event.id}:UnitActivated`, {
          id: `${event.id}:UnitActivated`,
          unitId: event.unitId,
          fromNode: String(event.data.brand ?? event.brand ?? ""),
          toNode: String(event.data.owner ?? ""),
          transitionType: "UnitActivated",
          txHash: event.txHash,
          blockTime: event.createdAt,
        });
      } else if (event.type === "unit_transferred") {
        this.provenanceEdges.set(`${event.id}:UnitTransferred`, {
          id: `${event.id}:UnitTransferred`,
          unitId: event.unitId,
          fromNode: String(event.data.from ?? ""),
          toNode: String(event.data.to ?? ""),
          transitionType: "UnitTransferred",
          txHash: event.txHash,
          blockTime: event.createdAt,
        });
      } else if (event.type === "claim_resolved" && event.data.outcome === "Replaced") {
        const unit = this.units.get(event.unitId);
        this.provenanceEdges.set(`${event.id}:UnitRetired`, {
          id: `${event.id}:UnitRetired`,
          unitId: event.unitId,
          fromNode: unit?.owner ?? "",
          toNode: "RETIRED",
          transitionType: "UnitRetired",
          txHash: event.txHash,
          blockTime: event.createdAt,
        });
      }
    }
  }

  async getUnitEvents(unitId: string): Promise<UnitEventRecord[]> {
    return [...this.events.values()]
      .filter((e) => e.unitId === unitId)
      .sort((a, b) => a.ledger - b.ledger);
  }

  async setTransferOffer(offer: TransferOfferCache): Promise<void> {
    this.offers.set(offer.unitId, { ...offer });
  }

  async getTransferOffer(unitId: string): Promise<TransferOfferCache | null> {
    return this.offers.get(unitId) ?? null;
  }

  async deleteTransferOffer(unitId: string): Promise<void> {
    this.offers.delete(unitId);
  }

  async upsertClaim(claim: ClaimRecord): Promise<void> {
    this.claims.set(`${claim.unitId}:${claim.claimId}`, { ...claim });
  }

  async getClaim(unitId: string, claimId: number): Promise<ClaimRecord | null> {
    return this.claims.get(`${unitId}:${claimId}`) ?? null;
  }

  async listUnitClaims(unitId: string): Promise<ClaimRecord[]> {
    return [...this.claims.values()]
      .filter((c) => c.unitId === unitId)
      .sort((a, b) => a.claimId - b.claimId);
  }

  async listServiceCenterClaims(serviceCenter: string): Promise<ClaimRecord[]> {
    return [...this.claims.values()].filter((c) => c.serviceCenter === serviceCenter);
  }

  async saveFileMetadata(file: FileMetadataRecord): Promise<void> {
    this.files.set(file.hash, { ...file });
  }

  async getFileMetadata(hash: string): Promise<FileMetadataRecord | null> {
    return this.files.get(hash) ?? null;
  }

  async upsertPasskeyWallet(wallet: PasskeyWalletRecord): Promise<void> {
    this.passkeyWallets.set(wallet.credentialId, { ...wallet });
  }

  async getPasskeyWallet(credentialId: string): Promise<PasskeyWalletRecord | null> {
    return this.passkeyWallets.get(credentialId) ?? null;
  }

  async getPasskeyWalletByAddress(walletAddress: string): Promise<PasskeyWalletRecord | null> {
    for (const w of this.passkeyWallets.values()) {
      if (w.walletAddress === walletAddress) {
        return w;
      }
    }
    return null;
  }

  async getProvenanceGraph(unitId: string): Promise<ProvenanceGraph> {
    const edges = [...this.provenanceEdges.values()]
      .filter((e) => e.unitId === unitId)
      .sort((a, b) => a.blockTime.localeCompare(b.blockTime) || a.id.localeCompare(b.id));
    return buildProvenanceGraph(unitId, edges);
  }

  async activateUnitAtomically(input: ActivateUnitInput): Promise<ActivateUnitResult> {
    const existing = this.units.get(input.unit.unitId);
    if (existing) {
      const duplicateAttempts = existing.duplicateAttempts + 1;
      const updated: UnitRecord = { ...existing, duplicateAttempts };
      this.units.set(existing.unitId, updated);
      await this.appendEvent({
        id: `dup:${existing.unitId}:${duplicateAttempts}`,
        unitId: existing.unitId,
        brand: existing.brand,
        batchId: existing.batchId,
        type: "duplicate_attempt",
        data: { caller: input.duplicateCaller },
        ledger: input.ledger,
        txHash: sha256Hex(`dup:${existing.unitId}:${duplicateAttempts}`),
        finalized: true,
        createdAt: input.createdAt,
      });
      return { activated: false, unit: updated, duplicateAttempts };
    }

    const created: UnitRecord = {
      ...input.unit,
      scanCount: this.scans.get(input.unit.unitId) ?? input.unit.scanCount,
    };
    this.units.set(created.unitId, created);
    await this.appendEvent({
      id: `act:${created.unitId}`,
      unitId: created.unitId,
      brand: created.brand,
      batchId: created.batchId,
      type: "unit_activated",
      data: { owner: created.owner, warranty_expiry: created.warrantyExpiry },
      ledger: input.ledger,
      txHash: input.txHash,
      finalized: true,
      createdAt: input.createdAt,
    });
    return { activated: true, unit: { ...created } };
  }

  async redeemTransferOfferAtomically(
    input: RedeemTransferOfferInput,
  ): Promise<RedeemTransferOfferResult> {
    const unit = this.units.get(input.unitId);
    if (!unit) {
      return { ok: false, status: 404, error: "UnitNotFound" };
    }
    const batch = this.batches.get(`${unit.brand}:${unit.batchId}`);
    if (batch?.recalled || unit.status === "Recalled") {
      return { ok: false, status: 409, error: "BatchRecalled" };
    }
    if (unit.status !== "Active") {
      return { ok: false, status: 409, error: `Unit${unit.status}` };
    }
    const offer = this.offers.get(unit.unitId);
    if (!offer) {
      return { ok: false, status: 404, error: "TransferOfferNotFound" };
    }
    if (input.nowSec > offer.expiresAt) {
      return { ok: false, status: 410, error: "TransferOfferExpired" };
    }
    if (input.codeHash !== offer.codeHash) {
      return { ok: false, status: 400, error: "InvalidTransferCode" };
    }

    const previousOwner = unit.owner;
    this.offers.delete(unit.unitId);
    this.units.set(unit.unitId, { ...unit, owner: input.newOwner });
    await this.appendEvent({
      id: `xfer:${unit.unitId}:${input.ledger}`,
      unitId: unit.unitId,
      brand: unit.brand,
      batchId: unit.batchId,
      type: "unit_transferred",
      data: { from: previousOwner, to: input.newOwner },
      ledger: input.ledger,
      txHash: input.txHash,
      finalized: true,
      createdAt: input.createdAt,
    });

    return {
      ok: true,
      unitId: unit.unitId,
      from: previousOwner,
      to: input.newOwner,
      warrantyExpiry: unit.warrantyExpiry,
    };
  }

  async createClaimAtomically(input: CreateClaimInput): Promise<CreateClaimResult> {
    const unit = this.units.get(input.unitId);
    if (!unit) {
      return { ok: false, status: 404, error: "UnitNotFound" };
    }
    if (unit.owner !== input.caller) {
      return { ok: false, status: 403, error: "NotAuthorized" };
    }
    const batch = this.batches.get(`${unit.brand}:${unit.batchId}`);
    if (batch?.recalled || unit.status === "Recalled") {
      return { ok: false, status: 409, error: "BatchRecalled" };
    }
    if (unit.status !== "Active") {
      return { ok: false, status: 409, error: `Unit${unit.status}` };
    }
    if (!this.serviceCenters.has(`${unit.brand}:${input.serviceCenter}`)) {
      return { ok: false, status: 403, error: "ServiceCenterNotAuthorized" };
    }
    if (input.nowSec > unit.warrantyExpiry) {
      return { ok: false, status: 409, error: "WarrantyExpired" };
    }
    if (unit.claimsUsed >= 5) {
      return { ok: false, status: 409, error: "ClaimLimitReached" };
    }

    const claimId = unit.claimsUsed + 1;
    this.units.set(unit.unitId, { ...unit, claimsUsed: claimId });
    this.claims.set(`${unit.unitId}:${claimId}`, {
      unitId: unit.unitId,
      claimId,
      serviceCenter: input.serviceCenter,
      outcome: "Pending",
      reportHash: "0".repeat(64),
      filedAt: input.nowSec,
      resolvedAt: null,
    });
    await this.appendEvent({
      id: `claim:${unit.unitId}:${claimId}`,
      unitId: unit.unitId,
      brand: unit.brand,
      batchId: unit.batchId,
      type: "claim_filed",
      data: { claim_id: claimId, service_center: input.serviceCenter },
      ledger: input.ledger,
      txHash: input.txHash,
      finalized: true,
      createdAt: input.createdAt,
    });

    return {
      ok: true,
      unitId: unit.unitId,
      claimId,
      outcome: "Pending",
    };
  }

  async resolveClaimAtomically(input: ResolveClaimInput): Promise<ResolveClaimResult> {
    const unit = this.units.get(input.unitId);
    if (!unit) {
      return { ok: false, status: 404, error: "UnitNotFound" };
    }
    const key = `${unit.unitId}:${input.claimId}`;
    const claim = this.claims.get(key);
    if (!claim) {
      return { ok: false, status: 404, error: "ClaimNotFound" };
    }
    if (claim.outcome !== "Pending") {
      return { ok: false, status: 409, error: "ClaimAlreadyResolved" };
    }
    if (claim.serviceCenter !== input.caller) {
      return { ok: false, status: 403, error: "ServiceCenterNotAuthorized" };
    }
    if (!this.serviceCenters.has(`${unit.brand}:${input.caller}`)) {
      return { ok: false, status: 403, error: "ServiceCenterNotAuthorized" };
    }

    this.claims.set(key, {
      ...claim,
      outcome: input.outcome,
      reportHash: input.reportHash,
      resolvedAt: input.resolvedAt,
    });
    if (input.outcome === "Replaced") {
      this.units.set(unit.unitId, { ...unit, status: "Retired" });
    }
    await this.appendEvent({
      id: `resolve:${unit.unitId}:${input.claimId}`,
      unitId: unit.unitId,
      brand: unit.brand,
      batchId: unit.batchId,
      type: "claim_resolved",
      data: {
        claim_id: input.claimId,
        outcome: input.outcome,
        report_hash: input.reportHash,
      },
      ledger: input.ledger,
      txHash: input.txHash,
      finalized: true,
      createdAt: input.createdAt,
    });

    return {
      ok: true,
      unitId: unit.unitId,
      claimId: input.claimId,
      outcome: input.outcome,
      reportHash: input.reportHash,
      resolvedAt: input.resolvedAt,
    };
  }
}

/**
 * Local file-backed repository extending InMemoryRepository for zero-Docker local development.
 */
export class JsonFileRepository extends InMemoryRepository {
  private readonly filePath: string;

  constructor(filePath = ".data/veritag-db.json") {
    super();
    this.filePath = filePath;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as Record<string, unknown>;
      for (const b of (raw.brands as BrandRecord[] | undefined) ?? []) {
        this.brands.set(b.address, b);
      }
      for (const sc of (raw.serviceCenters as string[] | undefined) ?? []) {
        this.serviceCenters.add(sc);
      }
      for (const b of (raw.batches as BatchRecord[] | undefined) ?? []) {
        this.batches.set(`${b.brand}:${b.batchId}`, b);
      }
      for (const u of (raw.batchUnits as BatchUnitProvisionRecord[] | undefined) ?? []) {
        this.batchUnits.set(u.unitId, u);
      }
      for (const u of (raw.units as UnitRecord[] | undefined) ?? []) {
        this.units.set(u.unitId, u);
      }
      for (const e of (raw.events as UnitEventRecord[] | undefined) ?? []) {
        this.events.set(e.id, e);
      }
      for (const o of (raw.offers as TransferOfferCache[] | undefined) ?? []) {
        this.offers.set(o.unitId, o);
      }
      for (const c of (raw.claims as ClaimRecord[] | undefined) ?? []) {
        this.claims.set(`${c.unitId}:${c.claimId}`, c);
      }
      for (const f of (raw.files as FileMetadataRecord[] | undefined) ?? []) {
        this.files.set(f.hash, f);
      }
      for (const w of (raw.passkeyWallets as PasskeyWalletRecord[] | undefined) ?? []) {
        this.passkeyWallets.set(w.credentialId, w);
      }
      for (const edge of (raw.provenanceEdges as ProvenanceEdgeRecord[] | undefined) ?? []) {
        this.provenanceEdges.set(edge.id, edge);
      }
      for (const [unitId, count] of (raw.scans as Array<[string, number]> | undefined) ?? []) {
        this.scans.set(unitId, count);
      }
    } catch {
      // Ignore corrupt local state on boot
    }
  }

  private flushToDisk(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const snapshot = {
      brands: [...this.brands.values()],
      serviceCenters: [...this.serviceCenters],
      batches: [...this.batches.values()],
      batchUnits: [...this.batchUnits.values()],
      units: [...this.units.values()],
      events: [...this.events.values()],
      offers: [...this.offers.values()],
      claims: [...this.claims.values()],
      files: [...this.files.values()],
      passkeyWallets: [...this.passkeyWallets.values()],
      provenanceEdges: [...this.provenanceEdges.values()],
      scans: [...this.scans.entries()],
    };
    writeFileSync(this.filePath, JSON.stringify(snapshot, null, 2), "utf8");
  }

  override async upsertBrand(brand: BrandRecord): Promise<void> {
    await super.upsertBrand(brand);
    this.flushToDisk();
  }

  override async setServiceCenter(
    brand: string,
    serviceCenter: string,
    authorized: boolean,
  ): Promise<void> {
    await super.setServiceCenter(brand, serviceCenter, authorized);
    this.flushToDisk();
  }

  override async insertBatch(
    batch: BatchRecord,
    units: BatchUnitProvisionRecord[],
  ): Promise<void> {
    await super.insertBatch(batch, units);
    this.flushToDisk();
  }

  override async purgeBatchSecrets(brand: string, batchId: string): Promise<void> {
    await super.purgeBatchSecrets(brand, batchId);
    this.flushToDisk();
  }

  override async markBatchRecalled(
    brand: string,
    batchId: string,
    reasonHash: string,
  ): Promise<void> {
    await super.markBatchRecalled(brand, batchId, reasonHash);
    this.flushToDisk();
  }

  override async upsertUnit(unit: UnitRecord): Promise<void> {
    await super.upsertUnit(unit);
    this.flushToDisk();
  }

  override async recordScan(unitId: string, ipHash: string, uaHash: string): Promise<number> {
    const count = await super.recordScan(unitId, ipHash, uaHash);
    this.flushToDisk();
    return count;
  }

  override async appendEvent(event: UnitEventRecord): Promise<void> {
    await super.appendEvent(event);
    this.flushToDisk();
  }

  override async setTransferOffer(offer: TransferOfferCache): Promise<void> {
    await super.setTransferOffer(offer);
    this.flushToDisk();
  }

  override async deleteTransferOffer(unitId: string): Promise<void> {
    await super.deleteTransferOffer(unitId);
    this.flushToDisk();
  }

  override async upsertClaim(claim: ClaimRecord): Promise<void> {
    await super.upsertClaim(claim);
    this.flushToDisk();
  }

  override async saveFileMetadata(file: FileMetadataRecord): Promise<void> {
    await super.saveFileMetadata(file);
    this.flushToDisk();
  }

  override async upsertPasskeyWallet(wallet: PasskeyWalletRecord): Promise<void> {
    await super.upsertPasskeyWallet(wallet);
    this.flushToDisk();
  }

  override async activateUnitAtomically(input: ActivateUnitInput): Promise<ActivateUnitResult> {
    const result = await super.activateUnitAtomically(input);
    this.flushToDisk();
    return result;
  }

  override async redeemTransferOfferAtomically(
    input: RedeemTransferOfferInput,
  ): Promise<RedeemTransferOfferResult> {
    const result = await super.redeemTransferOfferAtomically(input);
    if (result.ok) {
      this.flushToDisk();
    }
    return result;
  }

  override async createClaimAtomically(input: CreateClaimInput): Promise<CreateClaimResult> {
    const result = await super.createClaimAtomically(input);
    if (result.ok) {
      this.flushToDisk();
    }
    return result;
  }

  override async resolveClaimAtomically(input: ResolveClaimInput): Promise<ResolveClaimResult> {
    const result = await super.resolveClaimAtomically(input);
    if (result.ok) {
      this.flushToDisk();
    }
    return result;
  }
}

export class PostgresRepository implements Repository {
  private readonly pool: pg.Pool;

  constructor(databaseUrlOrPool: string | pg.Pool) {
    this.pool =
      typeof databaseUrlOrPool === "string"
        ? new pg.Pool({ connectionString: databaseUrlOrPool })
        : databaseUrlOrPool;
  }

  async ensureSchema(): Promise<MigrationResult> {
    return runDatabaseMigrations(this.pool);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async upsertBrand(brand: BrandRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO brands (address, admin, domain, verified, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (address) DO UPDATE
       SET admin = EXCLUDED.admin, domain = EXCLUDED.domain, verified = EXCLUDED.verified`,
      [brand.address, brand.admin, brand.domain, brand.verified, brand.createdAt],
    );
  }

  async getBrand(address: string): Promise<BrandRecord | null> {
    const res = await this.pool.query(
      `SELECT address, admin, domain, verified, created_at FROM brands WHERE address = $1`,
      [address],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      address: String(row.address),
      admin: String(row.admin),
      domain: String(row.domain),
      verified: Boolean(row.verified),
      createdAt: new Date(String(row.created_at)).toISOString(),
    };
  }

  async setServiceCenter(brand: string, serviceCenter: string, authorized: boolean): Promise<void> {
    await this.pool.query(
      `INSERT INTO service_centers (brand, service_center, authorized, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (brand, service_center) DO UPDATE
       SET authorized = EXCLUDED.authorized, updated_at = NOW()`,
      [brand, serviceCenter, authorized],
    );
  }

  async isServiceCenter(brand: string, serviceCenter: string): Promise<boolean> {
    const res = await this.pool.query(
      `SELECT authorized FROM service_centers WHERE brand = $1 AND service_center = $2`,
      [brand, serviceCenter],
    );
    return Boolean(res.rows[0]?.authorized);
  }

  async listBrandServiceCenters(brand: string): Promise<string[]> {
    const res = await this.pool.query(
      `SELECT service_center FROM service_centers WHERE brand = $1 AND authorized = TRUE ORDER BY updated_at ASC`,
      [brand],
    );
    return res.rows.map((row) => String(row.service_center));
  }

  async insertBatch(batch: BatchRecord, units: BatchUnitProvisionRecord[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO batches (brand, batch_id, merkle_root, warranty_months, product_meta_hash, unit_count, recalled, recall_reason_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          batch.brand,
          batch.batchId,
          batch.merkleRoot,
          batch.warrantyMonths,
          batch.productMetaHash,
          batch.unitCount,
          batch.recalled,
          batch.recallReasonHash,
          batch.createdAt,
        ],
      );
      for (const u of units) {
        await client.query(
          `INSERT INTO batch_units (unit_id, brand, batch_id, serial, serial_hash, secret_hash, encrypted_secret, proof)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
          [
            u.unitId,
            u.brand,
            u.batchId,
            u.serial,
            u.serialHash,
            u.secretHash,
            u.encryptedSecret,
            JSON.stringify(u.proof),
          ],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async getBatch(brand: string, batchId: string): Promise<BatchRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM batches WHERE brand = $1 AND batch_id = $2`,
      [brand, batchId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      brand: String(row.brand),
      batchId: String(row.batch_id),
      merkleRoot: String(row.merkle_root),
      warrantyMonths: Number(row.warranty_months),
      productMetaHash: String(row.product_meta_hash),
      unitCount: Number(row.unit_count),
      recalled: Boolean(row.recalled),
      recallReasonHash: row.recall_reason_hash ? String(row.recall_reason_hash) : null,
      createdAt: new Date(String(row.created_at)).toISOString(),
    };
  }

  async listBrandBatches(brand: string): Promise<BatchRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM batches WHERE brand = $1 ORDER BY created_at DESC`,
      [brand],
    );
    return res.rows.map((row) => ({
      brand: String(row.brand),
      batchId: String(row.batch_id),
      merkleRoot: String(row.merkle_root),
      warrantyMonths: Number(row.warranty_months),
      productMetaHash: String(row.product_meta_hash),
      unitCount: Number(row.unit_count),
      recalled: Boolean(row.recalled),
      recallReasonHash: row.recall_reason_hash ? String(row.recall_reason_hash) : null,
      createdAt: new Date(String(row.created_at)).toISOString(),
    }));
  }

  async listAllBatches(): Promise<BatchRecord[]> {
    const res = await this.pool.query(`SELECT * FROM batches ORDER BY created_at DESC`);
    return res.rows.map((row) => ({
      brand: String(row.brand),
      batchId: String(row.batch_id),
      merkleRoot: String(row.merkle_root),
      warrantyMonths: Number(row.warranty_months),
      productMetaHash: String(row.product_meta_hash),
      unitCount: Number(row.unit_count),
      recalled: Boolean(row.recalled),
      recallReasonHash: row.recall_reason_hash ? String(row.recall_reason_hash) : null,
      createdAt: new Date(String(row.created_at)).toISOString(),
    }));
  }

  async getBatchUnits(brand: string, batchId: string): Promise<BatchUnitProvisionRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM batch_units WHERE brand = $1 AND batch_id = $2 ORDER BY created_at ASC`,
      [brand, batchId],
    );
    return res.rows.map((row) => ({
      unitId: String(row.unit_id),
      brand: String(row.brand),
      batchId: String(row.batch_id),
      serial: String(row.serial),
      serialHash: String(row.serial_hash),
      secretHash: String(row.secret_hash),
      encryptedSecret: row.encrypted_secret ? String(row.encrypted_secret) : null,
      proof: row.proof as string[],
      exportedAt: row.exported_at ? new Date(String(row.exported_at)).toISOString() : null,
    }));
  }

  async getBatchUnitBySerialHash(
    brand: string,
    batchId: string,
    serialHash: string,
  ): Promise<BatchUnitProvisionRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM batch_units WHERE brand = $1 AND batch_id = $2 AND serial_hash = $3`,
      [brand, batchId, serialHash],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      unitId: String(row.unit_id),
      brand: String(row.brand),
      batchId: String(row.batch_id),
      serial: String(row.serial),
      serialHash: String(row.serial_hash),
      secretHash: String(row.secret_hash),
      encryptedSecret: row.encrypted_secret ? String(row.encrypted_secret) : null,
      proof: row.proof as string[],
      exportedAt: row.exported_at ? new Date(String(row.exported_at)).toISOString() : null,
    };
  }

  async purgeBatchSecrets(brand: string, batchId: string): Promise<void> {
    await this.pool.query(
      `UPDATE batch_units SET encrypted_secret = NULL, exported_at = NOW() WHERE brand = $1 AND batch_id = $2`,
      [brand, batchId],
    );
  }

  async markBatchRecalled(brand: string, batchId: string, reasonHash: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE batches SET recalled = TRUE, recall_reason_hash = $3 WHERE brand = $1 AND batch_id = $2`,
        [brand, batchId, reasonHash],
      );
      await client.query(
        `UPDATE units SET status = 'Recalled', updated_at = NOW() WHERE brand = $1 AND batch_id = $2 AND status = 'Active'`,
        [brand, batchId],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async upsertUnit(unit: UnitRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO units (unit_id, brand, batch_id, owner, status, activated_at, warranty_expiry, claims_used, duplicate_attempts, scan_count, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
       ON CONFLICT (unit_id) DO UPDATE
       SET owner = EXCLUDED.owner,
           status = EXCLUDED.status,
           claims_used = EXCLUDED.claims_used,
           duplicate_attempts = EXCLUDED.duplicate_attempts,
           updated_at = NOW()`,
      [
        unit.unitId,
        unit.brand,
        unit.batchId,
        unit.owner,
        unit.status,
        unit.activatedAt,
        unit.warrantyExpiry,
        unit.claimsUsed,
        unit.duplicateAttempts,
        unit.scanCount,
      ],
    );
  }

  async getUnit(unitId: string): Promise<UnitRecord | null> {
    const res = await this.pool.query(`SELECT * FROM units WHERE unit_id = $1`, [unitId]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      unitId: String(row.unit_id),
      brand: String(row.brand),
      batchId: String(row.batch_id),
      owner: String(row.owner),
      status: String(row.status) as UnitRecord["status"],
      activatedAt: Number(row.activated_at),
      warrantyExpiry: Number(row.warranty_expiry),
      claimsUsed: Number(row.claims_used),
      duplicateAttempts: Number(row.duplicate_attempts),
      scanCount: Number(row.scan_count),
    };
  }

  async listOwnerUnits(owner: string): Promise<UnitRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM units WHERE owner = $1 ORDER BY activated_at DESC`,
      [owner],
    );
    return res.rows.map((row) => ({
      unitId: String(row.unit_id),
      brand: String(row.brand),
      batchId: String(row.batch_id),
      owner: String(row.owner),
      status: String(row.status) as UnitRecord["status"],
      activatedAt: Number(row.activated_at),
      warrantyExpiry: Number(row.warranty_expiry),
      claimsUsed: Number(row.claims_used),
      duplicateAttempts: Number(row.duplicate_attempts),
      scanCount: Number(row.scan_count),
    }));
  }

  async listAllUnits(): Promise<UnitRecord[]> {
    const res = await this.pool.query(`SELECT * FROM units ORDER BY activated_at DESC`);
    return res.rows.map((row) => ({
      unitId: String(row.unit_id),
      brand: String(row.brand),
      batchId: String(row.batch_id),
      owner: String(row.owner),
      status: String(row.status) as UnitRecord["status"],
      activatedAt: Number(row.activated_at),
      warrantyExpiry: Number(row.warranty_expiry),
      claimsUsed: Number(row.claims_used),
      duplicateAttempts: Number(row.duplicate_attempts),
      scanCount: Number(row.scan_count),
    }));
  }

  async recordScan(unitId: string, ipHash: string, uaHash: string): Promise<number> {
    const res = await this.pool.query(
      `WITH inserted AS (
         INSERT INTO scans (unit_id, ip_hash, ua_hash)
         VALUES ($1, $2, $3)
         RETURNING 1
       ),
       updated AS (
         UPDATE units
         SET scan_count = scan_count + 1, updated_at = NOW()
         WHERE unit_id = $1
         RETURNING scan_count
       )
       SELECT COALESCE(
         (SELECT scan_count FROM updated),
         (SELECT COUNT(*)::bigint + (SELECT COUNT(*) FROM inserted) FROM scans WHERE unit_id = $1)
       ) AS total`,
      [unitId, ipHash, uaHash],
    );
    return Number(res.rows[0]?.total ?? 1);
  }

  private async insertEventWithSideEffects(
    client: pg.PoolClient,
    event: UnitEventRecord,
  ): Promise<void> {
    await client.query(
      `INSERT INTO unit_events (id, unit_id, brand, batch_id, type, data, ledger, tx_hash, finalized, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET finalized = EXCLUDED.finalized`,
      [
        event.id,
        event.unitId,
        event.brand,
        event.batchId,
        event.type,
        JSON.stringify(event.data),
        event.ledger,
        event.txHash,
        event.finalized,
        event.createdAt,
      ],
    );

    if (!event.unitId) return;

    if (event.type === "unit_activated") {
      await client.query(
        `INSERT INTO unit_provenance_edges (id, unit_id, from_node, to_node, transition_type, tx_hash, block_time)
         VALUES ($1, $2, $3, $4, 'UnitActivated', $5, $6)
         ON CONFLICT (id) DO NOTHING`,
        [
          `${event.id}:UnitActivated`,
          event.unitId,
          String(event.data.brand ?? event.brand ?? ""),
          String(event.data.owner ?? ""),
          event.txHash,
          event.createdAt,
        ],
      );
    } else if (event.type === "unit_transferred") {
      const fromAccount = String(event.data.from ?? "");
      const toAccount = String(event.data.to ?? "");
      await client.query(
        `INSERT INTO unit_provenance_edges (id, unit_id, from_node, to_node, transition_type, tx_hash, block_time)
         VALUES ($1, $2, $3, $4, 'UnitTransferred', $5, $6)
         ON CONFLICT (id) DO NOTHING`,
        [
          `${event.id}:UnitTransferred`,
          event.unitId,
          fromAccount,
          toAccount,
          event.txHash,
          event.createdAt,
        ],
      );
      await client.query(
        `INSERT INTO unit_transfers (id, unit_id, from_account, to_account, ledger, tx_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id, ledger) DO NOTHING`,
        [
          event.id,
          event.unitId,
          fromAccount,
          toAccount,
          event.ledger,
          event.txHash,
          event.createdAt,
        ],
      );
    } else if (event.type === "claim_resolved" && event.data.outcome === "Replaced") {
      const unitRes = await client.query(`SELECT owner FROM units WHERE unit_id = $1`, [
        event.unitId,
      ]);
      const fromNode = String(unitRes.rows[0]?.owner ?? "");
      await client.query(
        `INSERT INTO unit_provenance_edges (id, unit_id, from_node, to_node, transition_type, tx_hash, block_time)
         VALUES ($1, $2, $3, 'RETIRED', 'UnitRetired', $4, $5)
         ON CONFLICT (id) DO NOTHING`,
        [
          `${event.id}:UnitRetired`,
          event.unitId,
          fromNode,
          event.txHash,
          event.createdAt,
        ],
      );
    }
  }

  async appendEvent(event: UnitEventRecord): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.insertEventWithSideEffects(client, event);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async getUnitEvents(unitId: string): Promise<UnitEventRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM unit_events WHERE unit_id = $1 ORDER BY ledger ASC, created_at ASC`,
      [unitId],
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      unitId: row.unit_id ? String(row.unit_id) : null,
      brand: row.brand ? String(row.brand) : null,
      batchId: row.batch_id ? String(row.batch_id) : null,
      type: String(row.type),
      data: (row.data ?? {}) as Record<string, unknown>,
      ledger: Number(row.ledger),
      txHash: String(row.tx_hash),
      finalized: Boolean(row.finalized),
      createdAt: new Date(String(row.created_at)).toISOString(),
    }));
  }

  async setTransferOffer(offer: TransferOfferCache): Promise<void> {
    await this.pool.query(
      `INSERT INTO transfer_offers (unit_id, code_hash, expires_at, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (unit_id) DO UPDATE
       SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at, updated_at = NOW()`,
      [offer.unitId, offer.codeHash, offer.expiresAt],
    );
  }

  async getTransferOffer(unitId: string): Promise<TransferOfferCache | null> {
    const res = await this.pool.query(
      `SELECT unit_id, code_hash, expires_at FROM transfer_offers WHERE unit_id = $1`,
      [unitId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      unitId: String(row.unit_id),
      codeHash: String(row.code_hash),
      expiresAt: Number(row.expires_at),
    };
  }

  async deleteTransferOffer(unitId: string): Promise<void> {
    await this.pool.query(`DELETE FROM transfer_offers WHERE unit_id = $1`, [unitId]);
  }

  async upsertClaim(claim: ClaimRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO claims (unit_id, claim_id, service_center, outcome, report_hash, filed_at, resolved_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (unit_id, claim_id) DO UPDATE
       SET outcome = EXCLUDED.outcome, report_hash = EXCLUDED.report_hash, resolved_at = EXCLUDED.resolved_at`,
      [
        claim.unitId,
        claim.claimId,
        claim.serviceCenter,
        claim.outcome,
        claim.reportHash,
        claim.filedAt,
        claim.resolvedAt,
      ],
    );
  }

  async getClaim(unitId: string, claimId: number): Promise<ClaimRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM claims WHERE unit_id = $1 AND claim_id = $2`,
      [unitId, claimId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      unitId: String(row.unit_id),
      claimId: Number(row.claim_id),
      serviceCenter: String(row.service_center),
      outcome: String(row.outcome) as ClaimRecord["outcome"],
      reportHash: String(row.report_hash),
      filedAt: Number(row.filed_at),
      resolvedAt: row.resolved_at !== null ? Number(row.resolved_at) : null,
    };
  }

  async listUnitClaims(unitId: string): Promise<ClaimRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM claims WHERE unit_id = $1 ORDER BY claim_id ASC`,
      [unitId],
    );
    return res.rows.map((row) => ({
      unitId: String(row.unit_id),
      claimId: Number(row.claim_id),
      serviceCenter: String(row.service_center),
      outcome: String(row.outcome) as ClaimRecord["outcome"],
      reportHash: String(row.report_hash),
      filedAt: Number(row.filed_at),
      resolvedAt: row.resolved_at !== null ? Number(row.resolved_at) : null,
    }));
  }

  async listServiceCenterClaims(serviceCenter: string): Promise<ClaimRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM claims WHERE service_center = $1 ORDER BY filed_at DESC`,
      [serviceCenter],
    );
    return res.rows.map((row) => ({
      unitId: String(row.unit_id),
      claimId: Number(row.claim_id),
      serviceCenter: String(row.service_center),
      outcome: String(row.outcome) as ClaimRecord["outcome"],
      reportHash: String(row.report_hash),
      filedAt: Number(row.filed_at),
      resolvedAt: row.resolved_at !== null ? Number(row.resolved_at) : null,
    }));
  }

  async saveFileMetadata(file: FileMetadataRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO files (hash, uploader, mime, size, storage_key, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (hash) DO NOTHING`,
      [file.hash, file.uploader, file.mime, file.size, file.storageKey, file.createdAt],
    );
  }

  async getFileMetadata(hash: string): Promise<FileMetadataRecord | null> {
    const res = await this.pool.query(`SELECT * FROM files WHERE hash = $1`, [hash]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      hash: String(row.hash),
      uploader: String(row.uploader),
      mime: String(row.mime),
      size: Number(row.size),
      storageKey: String(row.storage_key),
      createdAt: new Date(String(row.created_at)).toISOString(),
    };
  }

  async upsertPasskeyWallet(wallet: PasskeyWalletRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO passkey_wallets (credential_id, wallet_address, public_key_hex, salt_hex, recovery_address, deployed, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (credential_id) DO UPDATE
       SET wallet_address = EXCLUDED.wallet_address,
           public_key_hex = EXCLUDED.public_key_hex,
           recovery_address = EXCLUDED.recovery_address,
           deployed = EXCLUDED.deployed`,
      [
        wallet.credentialId,
        wallet.walletAddress,
        wallet.publicKeyHex,
        wallet.saltHex,
        wallet.recoveryAddress,
        wallet.deployed,
        wallet.createdAt,
      ],
    );
  }

  async getPasskeyWallet(credentialId: string): Promise<PasskeyWalletRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM passkey_wallets WHERE credential_id = $1`,
      [credentialId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      credentialId: String(row.credential_id),
      walletAddress: String(row.wallet_address),
      publicKeyHex: String(row.public_key_hex),
      saltHex: String(row.salt_hex),
      recoveryAddress: row.recovery_address ? String(row.recovery_address) : null,
      deployed: Boolean(row.deployed),
      createdAt: new Date(String(row.created_at)).toISOString(),
    };
  }

  async getPasskeyWalletByAddress(walletAddress: string): Promise<PasskeyWalletRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM passkey_wallets WHERE wallet_address = $1 LIMIT 1`,
      [walletAddress],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      credentialId: String(row.credential_id),
      walletAddress: String(row.wallet_address),
      publicKeyHex: String(row.public_key_hex),
      saltHex: String(row.salt_hex),
      recoveryAddress: row.recovery_address ? String(row.recovery_address) : null,
      deployed: Boolean(row.deployed),
      createdAt: new Date(String(row.created_at)).toISOString(),
    };
  }

  async getProvenanceGraph(unitId: string): Promise<ProvenanceGraph> {
    const res = await this.pool.query(
      `SELECT id, unit_id, from_node, to_node, transition_type, tx_hash, block_time
       FROM unit_provenance_edges
       WHERE unit_id = $1
       ORDER BY block_time ASC, id ASC`,
      [unitId],
    );
    const edges: ProvenanceEdgeRecord[] = res.rows.map((row) => ({
      id: String(row.id),
      unitId: String(row.unit_id),
      fromNode: String(row.from_node),
      toNode: String(row.to_node),
      transitionType: String(row.transition_type),
      txHash: String(row.tx_hash),
      blockTime: new Date(String(row.block_time)).toISOString(),
    }));
    return buildProvenanceGraph(unitId, edges);
  }

  async activateUnitAtomically(input: ActivateUnitInput): Promise<ActivateUnitResult> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existingRes = await client.query(
        `SELECT * FROM units WHERE unit_id = $1 FOR UPDATE`,
        [input.unit.unitId],
      );
      const existingRow = existingRes.rows[0];
      if (existingRow) {
        const updatedRes = await client.query(
          `UPDATE units
           SET duplicate_attempts = duplicate_attempts + 1, updated_at = NOW()
           WHERE unit_id = $1
           RETURNING *`,
          [input.unit.unitId],
        );
        const row = updatedRes.rows[0];
        const duplicateAttempts = Number(row.duplicate_attempts);
        const updatedUnit: UnitRecord = {
          unitId: String(row.unit_id),
          brand: String(row.brand),
          batchId: String(row.batch_id),
          owner: String(row.owner),
          status: String(row.status) as UnitRecord["status"],
          activatedAt: Number(row.activated_at),
          warrantyExpiry: Number(row.warranty_expiry),
          claimsUsed: Number(row.claims_used),
          duplicateAttempts,
          scanCount: Number(row.scan_count),
        };
        await this.insertEventWithSideEffects(client, {
          id: `dup:${updatedUnit.unitId}:${duplicateAttempts}`,
          unitId: updatedUnit.unitId,
          brand: updatedUnit.brand,
          batchId: updatedUnit.batchId,
          type: "duplicate_attempt",
          data: { caller: input.duplicateCaller },
          ledger: input.ledger,
          txHash: sha256Hex(`dup:${updatedUnit.unitId}:${duplicateAttempts}`),
          finalized: true,
          createdAt: input.createdAt,
        });
        await client.query("COMMIT");
        return { activated: false, unit: updatedUnit, duplicateAttempts };
      }

      await client.query(
        `INSERT INTO units (unit_id, brand, batch_id, owner, status, activated_at, warranty_expiry, claims_used, duplicate_attempts, scan_count, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())`,
        [
          input.unit.unitId,
          input.unit.brand,
          input.unit.batchId,
          input.unit.owner,
          input.unit.status,
          input.unit.activatedAt,
          input.unit.warrantyExpiry,
          input.unit.claimsUsed,
          input.unit.duplicateAttempts,
          input.unit.scanCount,
        ],
      );
      await this.insertEventWithSideEffects(client, {
        id: `act:${input.unit.unitId}`,
        unitId: input.unit.unitId,
        brand: input.unit.brand,
        batchId: input.unit.batchId,
        type: "unit_activated",
        data: { owner: input.unit.owner, warranty_expiry: input.unit.warrantyExpiry },
        ledger: input.ledger,
        txHash: input.txHash,
        finalized: true,
        createdAt: input.createdAt,
      });
      await client.query("COMMIT");
      return { activated: true, unit: { ...input.unit } };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async redeemTransferOfferAtomically(
    input: RedeemTransferOfferInput,
  ): Promise<RedeemTransferOfferResult> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const unitRes = await client.query(
        `SELECT * FROM units WHERE unit_id = $1 FOR UPDATE`,
        [input.unitId],
      );
      const unitRow = unitRes.rows[0];
      if (!unitRow) {
        await client.query("ROLLBACK");
        return { ok: false, status: 404, error: "UnitNotFound" };
      }

      const brand = String(unitRow.brand);
      const batchId = String(unitRow.batch_id);
      const unitStatus = String(unitRow.status) as UnitRecord["status"];
      const previousOwner = String(unitRow.owner);
      const warrantyExpiry = Number(unitRow.warranty_expiry);

      const batchRes = await client.query(
        `SELECT recalled FROM batches WHERE brand = $1 AND batch_id = $2`,
        [brand, batchId],
      );
      if (Boolean(batchRes.rows[0]?.recalled) || unitStatus === "Recalled") {
        await client.query("ROLLBACK");
        return { ok: false, status: 409, error: "BatchRecalled" };
      }
      if (unitStatus !== "Active") {
        await client.query("ROLLBACK");
        return { ok: false, status: 409, error: `Unit${unitStatus}` };
      }

      const offerRes = await client.query(
        `SELECT unit_id, code_hash, expires_at FROM transfer_offers WHERE unit_id = $1 FOR UPDATE`,
        [input.unitId],
      );
      const offerRow = offerRes.rows[0];
      if (!offerRow) {
        await client.query("ROLLBACK");
        return { ok: false, status: 404, error: "TransferOfferNotFound" };
      }
      if (input.nowSec > Number(offerRow.expires_at)) {
        await client.query("ROLLBACK");
        return { ok: false, status: 410, error: "TransferOfferExpired" };
      }
      if (input.codeHash !== String(offerRow.code_hash)) {
        await client.query("ROLLBACK");
        return { ok: false, status: 400, error: "InvalidTransferCode" };
      }

      const delRes = await client.query(
        `DELETE FROM transfer_offers WHERE unit_id = $1 RETURNING unit_id`,
        [input.unitId],
      );
      if (delRes.rowCount === 0) {
        await client.query("ROLLBACK");
        return { ok: false, status: 404, error: "TransferOfferNotFound" };
      }

      await client.query(
        `UPDATE units SET owner = $2, updated_at = NOW() WHERE unit_id = $1`,
        [input.unitId, input.newOwner],
      );
      await this.insertEventWithSideEffects(client, {
        id: `xfer:${input.unitId}:${input.ledger}`,
        unitId: input.unitId,
        brand,
        batchId,
        type: "unit_transferred",
        data: { from: previousOwner, to: input.newOwner },
        ledger: input.ledger,
        txHash: input.txHash,
        finalized: true,
        createdAt: input.createdAt,
      });

      await client.query("COMMIT");
      return {
        ok: true,
        unitId: input.unitId,
        from: previousOwner,
        to: input.newOwner,
        warrantyExpiry,
      };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async createClaimAtomically(input: CreateClaimInput): Promise<CreateClaimResult> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const unitRes = await client.query(
        `SELECT * FROM units WHERE unit_id = $1 FOR UPDATE`,
        [input.unitId],
      );
      const unitRow = unitRes.rows[0];
      if (!unitRow) {
        await client.query("ROLLBACK");
        return { ok: false, status: 404, error: "UnitNotFound" };
      }

      const brand = String(unitRow.brand);
      const batchId = String(unitRow.batch_id);
      const owner = String(unitRow.owner);
      const unitStatus = String(unitRow.status) as UnitRecord["status"];
      const warrantyExpiry = Number(unitRow.warranty_expiry);
      const claimsUsed = Number(unitRow.claims_used);

      if (owner !== input.caller) {
        await client.query("ROLLBACK");
        return { ok: false, status: 403, error: "NotAuthorized" };
      }
      const batchRes = await client.query(
        `SELECT recalled FROM batches WHERE brand = $1 AND batch_id = $2`,
        [brand, batchId],
      );
      if (Boolean(batchRes.rows[0]?.recalled) || unitStatus === "Recalled") {
        await client.query("ROLLBACK");
        return { ok: false, status: 409, error: "BatchRecalled" };
      }
      if (unitStatus !== "Active") {
        await client.query("ROLLBACK");
        return { ok: false, status: 409, error: `Unit${unitStatus}` };
      }

      const scRes = await client.query(
        `SELECT authorized FROM service_centers WHERE brand = $1 AND service_center = $2`,
        [brand, input.serviceCenter],
      );
      if (!Boolean(scRes.rows[0]?.authorized)) {
        await client.query("ROLLBACK");
        return { ok: false, status: 403, error: "ServiceCenterNotAuthorized" };
      }
      if (input.nowSec > warrantyExpiry) {
        await client.query("ROLLBACK");
        return { ok: false, status: 409, error: "WarrantyExpired" };
      }
      if (claimsUsed >= 5) {
        await client.query("ROLLBACK");
        return { ok: false, status: 409, error: "ClaimLimitReached" };
      }

      const claimId = claimsUsed + 1;
      await client.query(
        `UPDATE units SET claims_used = $2, updated_at = NOW() WHERE unit_id = $1`,
        [input.unitId, claimId],
      );
      await client.query(
        `INSERT INTO claims (unit_id, claim_id, service_center, outcome, report_hash, filed_at, resolved_at)
         VALUES ($1, $2, $3, 'Pending', $4, $5, NULL)`,
        [input.unitId, claimId, input.serviceCenter, "0".repeat(64), input.nowSec],
      );
      await this.insertEventWithSideEffects(client, {
        id: `claim:${input.unitId}:${claimId}`,
        unitId: input.unitId,
        brand,
        batchId,
        type: "claim_filed",
        data: { claim_id: claimId, service_center: input.serviceCenter },
        ledger: input.ledger,
        txHash: input.txHash,
        finalized: true,
        createdAt: input.createdAt,
      });

      await client.query("COMMIT");
      return {
        ok: true,
        unitId: input.unitId,
        claimId,
        outcome: "Pending",
      };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async resolveClaimAtomically(input: ResolveClaimInput): Promise<ResolveClaimResult> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const unitRes = await client.query(
        `SELECT * FROM units WHERE unit_id = $1 FOR UPDATE`,
        [input.unitId],
      );
      const unitRow = unitRes.rows[0];
      if (!unitRow) {
        await client.query("ROLLBACK");
        return { ok: false, status: 404, error: "UnitNotFound" };
      }
      const brand = String(unitRow.brand);
      const batchId = String(unitRow.batch_id);

      const claimRes = await client.query(
        `SELECT * FROM claims WHERE unit_id = $1 AND claim_id = $2 FOR UPDATE`,
        [input.unitId, input.claimId],
      );
      const claimRow = claimRes.rows[0];
      if (!claimRow) {
        await client.query("ROLLBACK");
        return { ok: false, status: 404, error: "ClaimNotFound" };
      }
      if (String(claimRow.outcome) !== "Pending") {
        await client.query("ROLLBACK");
        return { ok: false, status: 409, error: "ClaimAlreadyResolved" };
      }
      if (String(claimRow.service_center) !== input.caller) {
        await client.query("ROLLBACK");
        return { ok: false, status: 403, error: "ServiceCenterNotAuthorized" };
      }

      const scRes = await client.query(
        `SELECT authorized FROM service_centers WHERE brand = $1 AND service_center = $2`,
        [brand, input.caller],
      );
      if (!Boolean(scRes.rows[0]?.authorized)) {
        await client.query("ROLLBACK");
        return { ok: false, status: 403, error: "ServiceCenterNotAuthorized" };
      }

      await client.query(
        `UPDATE claims
         SET outcome = $3, report_hash = $4, resolved_at = $5
         WHERE unit_id = $1 AND claim_id = $2`,
        [input.unitId, input.claimId, input.outcome, input.reportHash, input.resolvedAt],
      );
      if (input.outcome === "Replaced") {
        await client.query(
          `UPDATE units SET status = 'Retired', updated_at = NOW() WHERE unit_id = $1`,
          [input.unitId],
        );
      }
      await this.insertEventWithSideEffects(client, {
        id: `resolve:${input.unitId}:${input.claimId}`,
        unitId: input.unitId,
        brand,
        batchId,
        type: "claim_resolved",
        data: {
          claim_id: input.claimId,
          outcome: input.outcome,
          report_hash: input.reportHash,
        },
        ledger: input.ledger,
        txHash: input.txHash,
        finalized: true,
        createdAt: input.createdAt,
      });

      await client.query("COMMIT");
      return {
        ok: true,
        unitId: input.unitId,
        claimId: input.claimId,
        outcome: input.outcome,
        reportHash: input.reportHash,
        resolvedAt: input.resolvedAt,
      };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
}
