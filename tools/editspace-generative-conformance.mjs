#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function json(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}

function assertEqual(actual, expected, id) {
  if (JSON.stringify(stable(actual)) !== JSON.stringify(stable(expected))) {
    throw new Error(`${id}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
  }
}

function compareStamp(left, right) {
  if (left.seq !== right.seq) return left.seq < right.seq ? -1 : 1;
  if (left.actor !== right.actor) return left.actor < right.actor ? -1 : 1;
  if (left.op !== right.op) return left.op < right.op ? -1 : 1;
  return 0;
}

function replayOrder(operations) {
  const byID = new Map(operations.map((operation) => [operation.op, operation]));
  const remaining = new Set(byID.keys());
  const emitted = new Set();
  const ordered = [];
  while (remaining.size > 0) {
    let ready = [...remaining].map((id) => byID.get(id))
      .filter((operation) => (operation.deps ?? []).every((dependency) => !byID.has(dependency) || emitted.has(dependency)));
    if (ready.length === 0) ready = [...remaining].map((id) => byID.get(id));
    ready.sort(compareStamp);
    for (const operation of ready) {
      ordered.push(operation);
      remaining.delete(operation.op);
      emitted.add(operation.op);
    }
  }
  return ordered;
}

function materializeForGenerative(operations) {
  const entities = new Map();
  const applied = new Set();
  const key = (kind, id) => `${kind}\u0000${id}`;
  const write = (entity, fields, stamp) => {
    for (const [name, value] of Object.entries(fields ?? {})) {
      const register = entity.fields.get(name);
      if (!register || compareStamp(stamp, register.stamp) > 0) entity.fields.set(name, { value, stamp });
    }
  };
  const live = (entity) => entity && (!entity.tombstone || compareStamp(entity.tombstone, entity.creator) < 0);
  for (const operation of replayOrder(operations)) {
    const targetKey = key(operation.entity, operation.target);
    const existing = entities.get(targetKey);
    if (operation.action === "create") {
      const entity = existing ?? { creator: operation, fields: new Map(), tombstone: null };
      write(entity, operation.fields, operation);
      entities.set(targetKey, entity);
      applied.add(operation.op);
    } else if (operation.action === "update") {
      if (!live(existing)) continue;
      write(existing, operation.fields, operation);
      applied.add(operation.op);
    } else if (operation.action === "delete") {
      if (!existing) continue;
      if (!existing.tombstone || compareStamp(operation, existing.tombstone) > 0) existing.tombstone = operation;
      applied.add(operation.op);
    } else if (operation.action === "duplicate") {
      const source = entities.get(key(operation.entity, operation.source));
      if (!live(source)) continue;
      const entity = { creator: operation, fields: new Map(), tombstone: null };
      for (const [name, register] of source.fields) entity.fields.set(name, { value: register.value, stamp: operation });
      write(entity, operation.fields, operation);
      entities.set(targetKey, entity);
      applied.add(operation.op);
    }
  }
  return { entities, applied, ordered: replayOrder(operations), key, live };
}

const nonNull = (value) => value !== undefined && value !== null;
const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function registerLifecycle(modifier, fields, requester, fulfillment) {
  const lifecycle = {
    modifier, status: "pending", requester, fulfillment, epochOperationID: null, claimant: null, claimID: null,
    responseOperationID: null, result: null, error: null, ignoredOperationIDs: []
  };
  const status = fields.status;
  const claimant = fields.claimant;
  const claimID = fields.claimID;
  if (!["running", "done", "failed"].includes(status) || !nonNull(claimant) || !nonNull(claimID)) return lifecycle;
  if (claimant !== requester && fulfillment !== "fulfiller") return lifecycle;
  Object.assign(lifecycle, { status: "running", claimant, claimID });
  if (fields.responseToClaimID !== claimID) return lifecycle;
  if (status === "done" && !nonNull(fields.error)) {
    const hasCSG = isPlainObject(fields.resultCSG) && Number.isSafeInteger(fields.resultSchemaVersion);
    const hasMesh = typeof fields.resultMeshID === "string" && fields.resultMeshID.length > 0;
    if (hasCSG && !hasMesh) Object.assign(lifecycle, { status, result: { kind: "csg", csg: fields.resultCSG, schemaVersion: fields.resultSchemaVersion } });
    if (hasMesh && !nonNull(fields.resultCSG)) Object.assign(lifecycle, { status, result: { kind: "mesh", meshID: fields.resultMeshID } });
  } else if (status === "failed" && typeof fields.error === "string" && fields.error.length > 0) {
    Object.assign(lifecycle, { status, error: fields.error });
  }
  return lifecycle;
}

function responseResult(fields) {
  if (fields.status !== "done") return null;
  if (nonNull(fields.resultCSG)) return { kind: "csg", csg: fields.resultCSG, schemaVersion: fields.resultSchemaVersion };
  return { kind: "mesh", meshID: fields.resultMeshID };
}

function resolveGenerativeLifecycle(input) {
  const operations = input.operations.ops;
  const state = materializeForGenerative(operations);
  const entity = state.entities.get(state.key("modifier", input.modifier));
  if (!state.live(entity)) return null;
  const fields = Object.fromEntries([...entity.fields].map(([name, register]) => [name, register.value]));
  if (fields.modifierType !== "generative") return null;
  const requester = nonNull(fields.requester) ? fields.requester : entity.creator.actor;
  const fulfillment = nonNull(fields.fulfillment) ? fields.fulfillment : "self";

  const creatorIndex = state.ordered.findIndex((operation) => operation.op === entity.creator.op);
  const history = state.ordered.slice(creatorIndex).filter((operation) =>
    state.applied.has(operation.op) && operation.entity === "modifier" && operation.target === input.modifier);
  let epochIndex = -1;
  history.forEach((operation, index) => { if (operation.fields?.status === "pending") epochIndex = index; });
  if (epochIndex < 0) return registerLifecycle(input.modifier, fields, requester, fulfillment);

  const epoch = history[epochIndex];
  const members = history.slice(epochIndex + 1);
  const isClaim = (operation) => operation.fields?.status === "running";
  const isResponse = (operation) => ["done", "failed"].includes(operation.fields?.status);
  const isResultEdit = (operation) => operation.fields?.status === undefined &&
    ("resultCSG" in (operation.fields ?? {}) || "resultSchemaVersion" in (operation.fields ?? {}));
  const depends = (operation, id) => (operation.deps ?? []).includes(id);

  const winner = members
    .filter((operation) => isClaim(operation) && depends(operation, epoch.op) &&
      (operation.actor === requester || fulfillment === "fulfiller"))
    .sort(compareStamp)[0];
  const response = winner && members
    .filter((operation) => isResponse(operation) && operation.fields.responseToClaimID === winner.op &&
      operation.actor === winner.actor && depends(operation, winner.op))
    .sort(compareStamp)[0];

  const lifecycle = {
    modifier: input.modifier, status: "pending", requester, fulfillment, epochOperationID: epoch.op,
    claimant: null, claimID: null, responseOperationID: null, result: null, error: null, ignoredOperationIDs: []
  };
  const accepted = new Set();
  if (winner) {
    accepted.add(winner.op);
    Object.assign(lifecycle, { status: "running", claimant: winner.actor, claimID: winner.op });
  }
  if (response) {
    accepted.add(response.op);
    Object.assign(lifecycle, {
      status: response.fields.status,
      responseOperationID: response.op,
      result: responseResult(response.fields),
      error: response.fields.status === "failed" ? response.fields.error : null
    });
    if (lifecycle.result?.kind === "csg") {
      const responseIndex = members.indexOf(response);
      for (const operation of members.slice(responseIndex + 1)) {
        if (!isResultEdit(operation)) continue;
        if (!(operation.deps ?? []).some((id) => accepted.has(id) && id !== winner.op)) continue;
        if (nonNull(operation.fields.resultMeshID)) continue;
        if ("resultCSG" in operation.fields && !isPlainObject(operation.fields.resultCSG)) continue;
        if ("resultSchemaVersion" in operation.fields && !Number.isSafeInteger(operation.fields.resultSchemaVersion)) continue;
        accepted.add(operation.op);
        if ("resultCSG" in operation.fields) lifecycle.result.csg = operation.fields.resultCSG;
        if ("resultSchemaVersion" in operation.fields) lifecycle.result.schemaVersion = operation.fields.resultSchemaVersion;
      }
    }
  }
  lifecycle.ignoredOperationIDs = members
    .filter((operation) => (isClaim(operation) || isResponse(operation) || isResultEdit(operation)) && !accepted.has(operation.op))
    .map((operation) => operation.op);
  return lifecycle;
}

const operations = { resolveGenerativeLifecycle };

const manifest = await json(resolve(root, "conformance/generative-v1/manifest.json"));
if (manifest.protocolVersion !== 1) throw new Error("generative manifest must describe protocol v1");
const schema = await json(resolve(root, manifest.vectorSchema));
if (schema.$id !== "https://protocol.editspace.dev/schemas/generative-lifecycle-vector-v1.schema.json") {
  throw new Error("generative manifest references the wrong vector schema");
}

const ids = new Set();
for (const entry of manifest.vectors) {
  if (ids.has(entry.id)) throw new Error(`duplicate vector ID ${entry.id}`);
  ids.add(entry.id);
  const vector = await json(resolve(root, entry.path));
  if (vector.id !== entry.id) throw new Error(`${entry.id}: vector ID mismatch`);
  if (vector.protocolVersion !== 1) throw new Error(`${entry.id}: expected protocolVersion 1`);
  const operation = operations[vector.operation];
  if (!operation) throw new Error(`${entry.id}: unknown operation ${vector.operation}`);
  assertEqual(operation(vector.input), vector.expected, entry.id);
}

console.log(`Validated ${manifest.vectors.length} EditSpace generative lifecycle vectors.`);
