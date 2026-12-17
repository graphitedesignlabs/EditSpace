# EditSpace Protocol v1

Status: normative specification, September 2026.

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, and MAY are to be interpreted as described by RFC 2119 and RFC 8174 when they appear in uppercase.

## 1. Purpose and boundary

EditSpace is an application-, language-, platform-, transport-, and renderer-neutral protocol for collaboratively creating and editing shared 3D spaces. An EditSpace space is a synchronized 3D scene, not an arbitrary document. It contains scene objects, transforms, geometry, materials, modifiers, assets, hierarchy, constraints, and collaborator presence. It defines:

1. immutable durable operations;
2. deterministic validation, ordering, and materialization;
3. compatibility and preservation behavior;
4. ephemeral peer identity and presence; and
5. a common conformance contract.

It does not define native APIs, a particular modeling-kernel or scene-graph implementation, renderer, UI, durable-store product, or asset-transfer service. Network discovery, transport, synchronization, authentication, authorization, channel encryption, and relay behavior are specified separately in the draft `Docs/EditSpace-Networking-Design.md`. A platform library implements this specification; it does not extend or redefine the core rules.

## 2. JSON data model

Wire messages MUST be UTF-8 JSON objects. Values are JSON null, boolean, number, string, array, or object. Numbers MUST be finite. Integers used by this protocol MUST be in the inclusive range `0...9007199254740991` so every conforming implementation can represent them exactly.

Dates MUST be RFC 3339 timestamps with an explicit UTC offset. Senders SHOULD emit UTC using `Z`. Receivers MUST compare timestamps as instants, not strings. Timestamps never participate in durable merge ordering.

Identifiers and tokens are non-empty, case-sensitive Unicode strings. Implementations MUST compare protocol strings by Unicode scalar value, not locale-sensitive collation. Producers SHOULD use portable ASCII identifiers containing letters, digits, `-`, `_`, `.`, and `:`.

Unknown object members MUST be ignored when interpreting v1 and SHOULD be retained when forwarding or round-tripping an unmodified message. Object member order is insignificant. Duplicate JSON object keys MUST be rejected. Implementations MUST enforce practical resource limits.

The schemas in `schemas/` are normative for structural validation. Rules that relate multiple values or messages are normative in this document and are exercised by conformance vectors.

## 3. Durable operation envelope

An operation envelope is an object with:

| Member | Requirement | Meaning |
| --- | --- | --- |
| `kind` | REQUIRED | Exactly `editspace.operations`. |
| `v` | REQUIRED | Envelope schema version; exactly `1` for this specification. |
| `doc` | REQUIRED | Stable shared-space identifier. The short key is retained for v1 wire compatibility; it does not mean EditSpace is a general document protocol. |
| `ops` | REQUIRED | Array of zero or more operations. |

Every operation in `ops` MUST have the same `doc` space ID as its envelope. Envelopes are transport batches only: splitting, joining, or reordering envelopes MUST NOT change scene semantics.

### 3.1 Operation

| Member | Requirement | Meaning |
| --- | --- | --- |
| `v` | OPTIONAL | Operation schema version; defaults to `1`. |
| `doc` | REQUIRED | Shared-space identifier. |
| `op` | REQUIRED | Globally unique immutable operation identifier. `actor:seq` is recommended. |
| `actor` | REQUIRED | Stable author identifier. |
| `seq` | REQUIRED | Actor-local monotonically increasing safe integer. It is allocated across all spaces, not independently per space, so later space merges cannot create operation-ID collisions. |
| `deps` | OPTIONAL | Unique causal predecessor operation IDs; defaults to `[]`. |
| `action` | REQUIRED | Extensible action token. |
| `entity` | REQUIRED | Extensible entity-kind token. |
| `target` | Action-dependent | Target entity identifier. |
| `source` | Action-dependent | Source entity identifier. |
| `fields` | OPTIONAL | Independent JSON field writes; defaults to `{}`. |
| `args` | OPTIONAL | Action-specific JSON arguments; defaults to `{}`. |
| `features` | OPTIONAL | Unique required feature tokens; defaults to `[]`. |
| `producer` | OPTIONAL | Diagnostic producer metadata. |
| `createdAt` | OPTIONAL | Informational creation timestamp. |

An operation and all its members are immutable after publication. `op` identifies the complete decoded semantic value, including optional values after applying their defaults. Two encodings that differ only by omitted default members are therefore exact duplicates. Reusing `op` for different semantic content is an `operationIDCollision`; the later value MUST NOT replace the first.

When spaces have been merged under section 3.4, implementations compare and route `doc` after resolving it to the component's canonical space ID. An implementation MAY create a canonicalized in-memory copy for an operation log that requires one space ID, but MUST preserve the original wire representation when forwarding or durably archiving it. Canonicalization alone does not create a distinct operation and MUST NOT change `op`, `actor`, `seq`, dependencies, content, or ordering stamp.

`producer` contains required string members `app` and `library`, with optional `appVersion` and `libraryVersion`. Producer data and `createdAt` MUST NOT influence validation support, authorization, ordering, or materialization.

### 3.2 Core tokens

Core actions are `create`, `update`, `delete`, `duplicate`, `link`, and `unlink`.

Core entity kinds are `space`, `object`, `mesh`, `vertex`, `face`, `modifier`, `material`, `asset`, `constraint`, `parameter`, `dependency`, and `legacySnapshot`. The v1 `document` token is a deprecated compatibility spelling for `space` metadata; producers MUST emit `space`.

Core feature tokens are `core.v1`, `scene3d.v1`, `mesh.v1`, `modifiers.v1`, `pbrMaterial.v1`, `crud.v1`, `duplicate.v1`, `linkedDuplicate.v1`, `dependencyGraph.v1`, and `presence.v1`.

Action, entity, and feature domains are open. Extension tokens SHOULD use a reverse-DNS or similarly collision-resistant prefix. An unknown token MUST NOT be interpreted as a known token.

### 3.3 Action requirements

| Action | Required IDs | Effect |
| --- | --- | --- |
| `create` | `target` | Creates the target or applies its supplied writes to an existing live target. It does not remove a tombstone. |
| `update` | `target` | Applies supplied field writes to an existing live target. |
| `delete` | `target` | Places a tombstone on an existing target. |
| `duplicate` | `source`, `target` | Creates/replaces target from a live source, then overlays supplied fields. |
| `link` | `source`, `target` | Adds target to the source's link set. |
| `unlink` | `source`, `target` | Removes target from the source's link set. |

For `link` and `unlink`, `entity` is the kind of both source and target. Cross-kind links require an extension action whose semantics declare both kinds.

### 3.4 Space merge envelope

A space merge envelope records immutable declarations that previously distinct space identifiers refer to one logical shared space. It contains:

| Member | Requirement | Meaning |
| --- | --- | --- |
| `kind` | REQUIRED | Exactly `editspace.space-merges`. |
| `v` | REQUIRED | Envelope schema version; exactly `1` for this specification. |
| `declarations` | REQUIRED | Array of zero or more merge declarations. |

Each declaration contains `first` and `second` space identifiers. The pair is unordered semantically and producers MUST encode the lexicographically lesser identifier as `first`. Repeated declarations are exact idempotent duplicates. A declaration joining a space to itself is valid but has no effect.

Declarations form an undirected graph. Every connected component is one logical space, and its canonical space ID is the lexicographically least member. Implementations MUST resolve aliases transitively. Applying the same declaration set in any grouping, arrival order, join order, or replay order MUST produce the same components and canonical identifiers.

After a merge, operation envelopes addressed to any member of the component belong to the same logical space. Receivers MUST resolve both the envelope `doc` and operation `doc` before enforcing the expected-space check. Operations keep their original identity and stamp. Peers SHOULD exchange their complete retained declaration sets when negotiating or reconnecting so transitive merges converge without requiring the original participants to remain online. Authorization to accept a declaration is transport- or application-specific and outside this protocol.

Space merge declarations are durable coordination metadata, not scene operations. They MUST NOT be inserted into the operation log or materialized as scene entities. Presence remains ephemeral and follows the resolved canonical space.

### 3.5 Shared 3D scene model

The `fields` object is not an opaque application dictionary for core entities. The field names and value shapes below are the interoperable EditSpace scene model. `create` supplies an entity's initial fields. `update` is a sparse field patch: omitted fields are unchanged, and each supplied top-level field is an independent last-writer-wins register. Arrays and nested objects are atomic values unless their contents are modeled as separate entities.

Unknown fields are extensions and MUST use a collision-resistant prefix. Implementations MUST preserve them, but MUST NOT guess their meaning. A core field with the wrong value shape is `invalidOperation`.

#### Coordinate and numeric conventions

- Linear values are meters unless a field explicitly declares another unit.
- The canonical coordinate system is right-handed, Y-up, with the local forward direction along negative Z.
- A `vec2`, `vec3`, or `vec4` is a JSON array containing exactly 2, 3, or 4 finite numbers.
- An axis-angle rotation is `[axisX, axisY, axisZ, angleRadians]` with a normalized axis. A quaternion field, where explicitly named, is `[x, y, z, w]` and MUST be normalized before emission.
- A 4×4 transform is 16 finite numbers in column-major order. Indices `0...3` are column 0, `4...7` are column 1, `8...11` are column 2, and `12...15` are the translation column. It maps entity-local coordinates into parent coordinates using column vectors.
- A color is sRGB `[red, green, blue, alpha]`, with every component in `0...1`.
- Angles are radians. Texture coordinates use `[u, v]` with the texture origin at the lower-left.
- An adapter for a Z-up or left-handed host MUST convert at the protocol boundary.

#### `space` fields

| Field | Value | Meaning |
| --- | --- | --- |
| `name` | string | User-visible space name. |
| `units` | `"meters"` | Canonical linear unit. |
| `upAxis` | `"Y"` | Canonical up axis. |
| `handedness` | `"right"` | Canonical handedness. |
| `rootObjectIDs` | entity-ID array | Ordered roots of the shared scene. |
| `environmentAssetID` | entity ID | Optional environment/lighting asset. |

#### `object` fields

| Field | Value | Meaning |
| --- | --- | --- |
| `name` | string | User-visible object name. |
| `objectType` | token | Semantic type such as `mesh`, `curve`, `light`, `camera`, or `group`. |
| `parentID` | entity ID or null | Parent object; null means scene root. |
| `frameID` | entity ID or null | Spatial `frame` the object originated in (section 3.7). Its `anchorID` and `transform` belong to that frame. |
| `anchorID` | identifier or null | Physical anchor the object is placed on. Null or absent means the object is in its author's device frame. |
| `transform` | matrix4 | Authoritative local transform. For a root object with an `anchorID`, relative to that anchor. |
| `pivot` | matrix4 | Local modeling pivot. |
| `visible` | boolean | Scene visibility. |
| `opacity` | number | Object opacity in `0...1`. |
| `meshID` | entity ID | Referenced authoritative source mesh entity. |
| `evaluatedMeshID` | entity ID or null | Optional non-authoritative mesh cache containing the object's evaluated post-modifier geometry. |
| `materialIDs` | entity-ID array | Ordered material slots. |
| `modifierIDs` | entity-ID array | Ordered modifier stack. |

An `anchorID` names a physical anchor (for example an ARKit anchor identifier) shared through the application's tracking layer; EditSpace treats it as an opaque identifier and does not transport the anchor's pose. Any number of objects MAY reference the same anchor, so a producer adding an object to an existing anchor sets that anchor's identifier on the create. A receiver that can resolve the anchor MUST place a root object relative to it. A receiver that cannot resolve it MUST NOT substitute another anchor; it MAY wait for the anchor or use an application-profile fallback such as a world transform in the author's frame. Deleting objects does not delete their anchor, and an object's `anchorID` MAY change by update (the object then moves to the new anchor with its `transform` reinterpreted relative to it). Spatial frames remain per-device coordinate systems; an anchor is a point within a frame, not a frame.

`position`, `orientation`, and `scale` MAY be used instead of `transform` for component editing. `orientation` uses axis-angle; `quaternion` is the optional quaternion alternative. When an operation supplies `transform`, it is authoritative for that operation; otherwise supplied components patch the prior decomposition. Producers SHOULD avoid sending multiple rotation representations in one operation.

#### Geometry

A `mesh` may use a bulk representation for import, creation, or whole-mesh replacement:

| Field | Value | Meaning |
| --- | --- | --- |
| `positions` | vec3 array | Vertex positions in mesh-local meters. |
| `normals` | vec3 array | Optional per-position normals. |
| `textureCoordinates` | vec2 array | Optional per-position UV coordinates. |
| `colors` | color array | Optional per-position colors. |
| `faces` | integer-array array | Polygon vertex indices into `positions`; each face has at least three indices. |
| `materialIndices` | non-negative integer array | Optional material slot for each face. |
| `bounds` | `{min: vec3, max: vec3}` | Optional local-space bounds cache. |

All indices MUST be in range. If normals, UVs, colors, or material indices are present, their counts MUST match the corresponding positions or faces. Because each top-level field is atomic, producers changing mesh topology SHOULD update all dependent arrays in one operation.

For fine-grained concurrent modeling, vertices and faces are separate stable entities. A `vertex` create has required `meshID` and `position`, with optional `normal`, `textureCoordinate`, and `color`. A `face` create has required `meshID` and an ordered `vertexIDs` array of at least three stable vertex IDs, plus optional `materialID`. Every `vertex` or `face` create, update, and delete MUST carry its owning `meshID`; ownership cannot be inferred from earlier operations. Deleting a mesh does not erase its vertex/face operation history.

#### `modifier` fields

A modifier create has required `objectID`, `modifierType`, `enabled`, and `order`. Every modifier create, update, and delete MUST carry its owning `objectID`; ownership cannot be inferred from earlier operations. Its parameter fields are semantic inputs; generated geometry is a cache and MUST NOT be synchronized as authoritative state when the inputs are available. The only exception is the generative mesh result defined in section 3.6.

| Entity | Required on create | Required on update and delete |
| --- | --- | --- |
| `vertex` | `meshID`, `position` | `meshID` |
| `face` | `meshID`, `vertexIDs` | `meshID` |
| `modifier` | `objectID`, `modifierType`, `enabled`, `order` | `objectID` |

A producer MAY publish the complete evaluated post-modifier result as a mesh entity and reference it from the object with `evaluatedMeshID`. The producer SHOULD refresh that mesh whenever the visible modifier result changes and SHOULD set `evaluatedMeshID` to null when no evaluated cache is available. A receiver that supports the complete active modifier stack SHOULD evaluate the semantic inputs and ignore this cache. A receiver that cannot evaluate the complete stack MAY render the evaluated mesh instead. Receivers MUST NOT treat the evaluated mesh as modifier source geometry or apply the modifier stack to it.

Core modifier types and fields include:

| `modifierType` | Fields |
| --- | --- |
| `circle` | `segments` integer ≥ 3, `radius` dimension |
| `polyline` | `vertices` vec3 array, optional `closed` boolean |
| `box` | `width`, `height`, `depth` dimensions |
| `sphere` | `radius` dimension, optional `segments` integer |
| `extrusion` | `depth` number, optional `localNormal` vec3 and `pathPoints` vec3 array |
| `extrudePipe` | `radius` number, `capEnds` boolean |
| `smooth` | `minimumResolution` integer, `curveResolution` integer |
| `closeLoop`, `solidify`, `shiftToSurface` | Type-specific extension parameters, if any |
| `strokeRenderer`, `wireframe` | `width` number, optional `color` and rendering-mode token |
| `label` | `text` string |
| `externalModel` | optional `embeddedMesh` using the bulk mesh shape, or an asset reference |
| `generative` | Request, claim, and result fields defined in section 3.6 |

A dimension is `{ "valueMeters": number }` with optional authoring metadata such as display value, unit symbol, or defining points. Implementations compute generated vertices from modifier inputs deterministically where they support the modifier type.

#### `material` and `asset` fields

Core materials use a metallic/roughness PBR vocabulary: `name`, `baseColor`, `metallic`, `roughness`, `emissiveColor`, `opacity`, `doubleSided`, `baseColorTextureAssetID`, `normalTextureAssetID`, and `metallicRoughnessTextureAssetID`. Colors use sRGB; scalar factors are in `0...1`.

An asset contains `name`, `uri`, `mediaType`, and `sha256`. `sha256` is the lowercase hexadecimal digest of the referenced bytes. Large mesh buffers, textures, and media SHOULD travel through the asset channel while their IDs, hashes, and scene relationships travel through operations.

The normative structural shapes for these fields are in `schemas/scene-fields-v1.schema.json` and are exercised by conformance fixtures.

### 3.6 Generative modifier lifecycle

A `generative` modifier asks a collaborator to produce geometry for its owning object from a natural-language prompt. Its request fields are semantic inputs. Its claim and response fields coordinate which actor performs the work and record the result. Concurrent claims and late responses are ordinary field writes, so receivers MUST NOT read the lifecycle directly from the materialized field registers when the modifier's operations are available. They derive it with the resolution rules in this section. These rules apply to live modifiers whose materialized `modifierType` is `generative`.

#### Request fields

| Field | Value | Meaning |
| --- | --- | --- |
| `prompt` | non-empty string | Natural-language description of the requested geometry. |
| `units` | `"meters"` | Linear unit of `bounds` and of the result. |
| `bounds` | `{min: vec3, max: vec3}` or null | Optional requested local-space bounds. Every `min` component MUST NOT exceed the matching `max` component. |
| `status` | `pending`, `running`, `done`, or `failed` | Lifecycle register written by request, reset, claim, and response operations. |
| `requester` | actor ID | Actor that made the request, fulfils a `self` request, and bears its cost. |
| `fulfillment` | `self` or `fulfiller` | Which actors may claim the request. |
| `providerPreference` | unique token array or null | Ordered application-defined generator preferences. Absent, null, or empty means no preference. |
| `entitlement` | string or null | Opaque proof that the requester may consume a generation. |

A producer creating a request MUST supply `prompt`, `units`, `status = pending`, `requester` set to its own actor ID, and `fulfillment`. A request without `requester` is a legacy request: its requester is the actor of the operation that created the modifier's current incarnation. A request without `fulfillment` is a `self` request. Receivers MUST apply these defaults; producers MUST NOT rely on them for new requests.

`entitlement` is reserved for providers that bill or rate-limit generation, for example a signed purchase transaction or a provider-issued credit token. EditSpace never interprets it, and it MUST NOT influence validation, ordering, materialization, or lifecycle resolution. Every collaborator in the space can read it, so producers MUST NOT place reusable secrets in it and SHOULD keep it below 16,384 UTF-8 bytes. A provider that requires an entitlement verifies it before claiming.

#### Claim, response, and result fields

| Field | Value | Meaning |
| --- | --- | --- |
| `claimant` | actor ID or null | Actor that claimed the request. |
| `claimID` | operation ID or null | ID of the claiming operation. |
| `responseToClaimID` | operation ID or null | Claim answered by a response. |
| `resultCSG` | object or null | Structured constructive-solid-geometry result. |
| `resultSchemaVersion` | positive safe integer or null | Version of the application schema that describes `resultCSG`. |
| `resultMeshID` | entity ID or null | Authoritative mesh result from a mesh-only provider. |
| `error` | non-empty string or null | Diagnostic for a failed response. |

#### Lifecycle operations

Every lifecycle operation is a modifier `create` or `update` that carries `objectID`. A receiver MUST reject the following operations as `invalidOperation`:

1. a `create` with `modifierType = generative` that lacks a non-empty `prompt`, `units = "meters"`, or `status = pending`, unless it is a valid completed create (see Completed create below);
2. an operation other than a completed create that writes `prompt`, `units`, `bounds`, `requester`, `fulfillment`, or `providerPreference` without writing `status = pending`;
3. a **reset**, which is an `update` writing `status = pending`, that does not write null to `claimant`, `claimID`, `responseToClaimID`, `resultMeshID`, and `error`;
4. a **claim**, which writes `status = running`, whose `claimant` is not the operation's `actor`, whose `claimID` is not the operation's `op`, that does not write null to `responseToClaimID`, `resultMeshID`, and `error`, or that writes a non-null `resultCSG` or `resultSchemaVersion`;
5. a **success response**, which writes `status = done`, without a `responseToClaimID`, without a null `error`, or without exactly one non-null result: either an object `resultCSG` together with `resultSchemaVersion`, or `resultMeshID`. The other result field MUST be absent or null;
6. a **failure response**, which writes `status = failed`, without a `responseToClaimID`, without a non-empty `error`, without a null `resultMeshID`, or with a non-null `resultCSG`; and
7. a success or failure response whose `deps` do not contain its `responseToClaimID`. A completed create is exempt.

A reset SHOULD also write null to `resultCSG` and `resultSchemaVersion`. Producers SHOULD write null to the unused result field of a success response so that a stale register from an earlier epoch cannot remain visible. A **result edit** writes `resultCSG` or `resultSchemaVersion` without writing `status`.

#### Completed create

A **completed create** reinstates an already-completed generation, for example when undoing the deletion of a generated object, without a new request, claim, or provider call. It is a modifier `create` with `modifierType = generative` and `status = done` that carries:

- every field a request requires: `objectID`, `enabled`, a non-negative integer `order`, a non-empty `prompt`, and `units = "meters"`, together with any other request fields being restored (`bounds`, `fulfillment`, `providerPreference`, `entitlement`);
- a non-empty `requester`;
- non-empty `claimant` and `claimID`, where `claimant` equals `requester` unless `fulfillment = fulfiller`;
- `responseToClaimID` equal to `claimID`; and
- exactly one result, either an object `resultCSG` with a positive `resultSchemaVersion` or a non-empty `resultMeshID`, with the other result field and `error` absent or null.

A completed create needs no dependency on its claim, which normally belongs to an earlier incarnation. A receiver MUST reject as `invalidOperation` a generative `create` with `status = done` that does not satisfy these rules, and any generative `create` whose status is `running` or `failed`. A completed create resolves as `done` with its result, and result edits that depend on it apply as they would after an accepted response. A completed create stamped after the modifier's winning delete restores the modifier under the same ID (section 6). Every other request still begins `pending` and follows request, claim, and response.

#### Lifecycle resolution

Resolution is a deterministic function of the accepted operations available to the receiver. For a modifier:

1. Materialize the space as specified in section 6. Let `C` be the operation that created the modifier's current incarnation, and let `H` be the applied operations that target the modifier, in section 5 replay order, beginning with `C`.
2. The **requester** is the materialized `requester` value, or the actor of `C` when that value is absent or null. The **fulfillment** is the materialized `fulfillment` value, or `self` when it is absent or null.
3. An **epoch-opening operation** is an operation in `H` that writes `status = pending`. The current epoch `E` is the last epoch-opening operation in `H`. Only operations after `E` in `H` participate in the steps below. If `H` contains no epoch-opening operation and `C` is a completed create, `C` is both the epoch and the accepted response: the status is `done`, the claimant, claim ID, and result are those of `C`, and step 6 applies with `R = C`. If `H` contains no epoch-opening operation otherwise, which happens when `C` is a `duplicate`, the receiver MUST use register evaluation instead.
4. A claim in the epoch is **eligible** when its `deps` contain `E` and either its actor is the requester or the fulfillment is `fulfiller`. The **winning claim** `W` is the eligible claim with the least operation stamp (section 5), that is, the lowest `(seq, actor, op)`.
5. A success or failure response in the epoch is **eligible** when `W` exists, its `responseToClaimID` equals `W.op`, its actor equals `W.actor`, and its `deps` contain `W.op`. The **accepted response** `R` is the eligible response with the least operation stamp.
6. When `R` is a success response with a `resultCSG`, a result edit after `R` in the epoch is **accepted** when its `deps` contain `R` or an earlier accepted result edit, it does not write a non-null `resultMeshID`, and any `resultCSG` it writes is an object. Accepted result edits overlay the result of `R` in replay order.
7. Without `W`, the status is `pending`. With `W` and without `R`, the status is `running`. Otherwise the status, result, and error are those of `R` after step 6.

Every other claim, response, and result edit in the epoch is **ignored**. Its field writes remain in the materialized registers, but receivers MUST NOT treat it as changing the lifecycle. Because the materialized registers can therefore disagree with the resolved lifecycle, applications MUST present and act on the resolved lifecycle.

**Register evaluation.** When `H` has no epoch-opening operation, or the receiver holds only a state snapshot of the current epoch, the receiver evaluates the materialized registers. The request is `pending` unless `status` is `running`, `done`, or `failed` and both `claimant` and `claimID` are non-null; a `claimant` other than the requester is accepted only for a `fulfiller` request. A `done` or `failed` status additionally requires `responseToClaimID` to equal `claimID` and the response shape from the lifecycle operation rules; otherwise the request is `running`. Register evaluation cannot apply the winning-claim rule, so snapshot producers SHOULD retain the operations of a `pending` or `running` epoch in the committed operation tail.

#### Claiming

A `self` request MUST be claimed only by its requester. The requester SHOULD claim it immediately after creating it, and SHOULD create the request and its claim in the same batch.

A `fulfiller` request MAY be claimed by its requester or by an actor whose endpoint advertises the `com.graphite.generative-fulfiller` network capability (`Docs/EditSpace-Networking-Design.md` section 4.3.1). An actor MUST NOT claim a `fulfiller` request unless it is the requester or its endpoint advertises that capability. A requester SHOULD create a `fulfiller` request only while it is connected to an endpoint advertising the capability.

Capabilities are session state, not durable state, so resolution does not check them and every receiver resolves the same winning claim. The requester enforces capability admission. An actor is an admitted fulfiller when the requester observed an endpoint advertising the capability whose presence identity (section 7) reports that actor, or when application configuration binds the actor to such an endpoint. If `W` belongs to an actor that is neither the requester nor an admitted fulfiller, the requester MUST NOT use its result and MUST reset the request.

If no claim wins a `fulfiller` request within the fulfiller pickup timeout, the requester SHOULD reset it with `fulfillment = self` and fulfil it itself. The timeout is application-configurable; the RECOMMENDED default is 5 seconds.

A claimant MUST re-evaluate the lifecycle whenever it receives operations for the modifier. As soon as its claim is not the winning claim, its epoch is no longer current, or the modifier is tombstoned, it MUST abandon the work and MUST NOT publish a response for that claim. An actor MUST NOT publish more than one claim in an epoch.

Under network v1, actor IDs, Peer IDs, and capabilities are unauthenticated. These rules are therefore cooperative: they prevent honest collaborators from duplicating work and charges, but they do not stop a malicious peer from forging a claim or result. A provider that charges for generation MUST authenticate the request, for example through `entitlement`, instead of trusting `requester`.

#### Results

A success response carries exactly one result.

`resultCSG` is the preferred result. It is a structured constructive-solid-geometry description whose content is owned by the application schema identified by `resultSchemaVersion`. EditSpace treats it as an opaque JSON object apart from this section. It is a semantic input: every receiver that supports the schema version evaluates it deterministically into geometry, and that geometry is a cache that MUST NOT be synchronized as authoritative state. A producer MAY publish the evaluated geometry through `evaluatedMeshID` as described in section 3.5, and a receiver that does not support the schema version MAY render that cache. Producers MUST NOT emit a `resultCSG` whose JSON encoding exceeds 262,144 UTF-8 bytes; a larger result MUST use the mesh path. An accepted result edit changes the result without restarting the lifecycle.

`resultMeshID` is for mesh-only providers whose output cannot be derived from the request. It is the only exception to the section 3.5 rule that generated geometry is a cache: the referenced mesh is authoritative modifier output, and receivers MUST NOT regenerate it from the prompt. The claimant MUST publish the mesh as a `mesh` entity using the bulk representation before the response, and the response SHOULD list the mesh's creating operation in `deps`. The mesh MUST satisfy the geometry rules in section 3.5, MUST NOT contain more than 262,144 positions or 524,288 faces, and its creating operation MUST fit in a single transport message. A receiver MUST treat a mesh result that is missing, tombstoned, invalid, or over these limits as unusable without changing the resolved status. The requester MAY then reset the request.

#### Reset

A reset opens a new epoch. Every earlier claim and response becomes ignored, and claimants of earlier epochs MUST abandon their work.

- An operation that changes `prompt`, `units`, `bounds`, `providerPreference`, `requester`, or `fulfillment` is a reset. A producer changing `prompt`, `bounds`, or `providerPreference` SHOULD also write its own actor ID as `requester`, because the change starts a new generation.
- A result edit after `done` is a normal edit, not a reset.
- `failed` and `done` are terminal for their epoch. A later claim cannot reopen them; a retry requires a reset.
- The requester MAY reset a `running` request whose claimant has been absent for longer than the claim timeout. A claimant is absent while the requester holds no unexpired presence record whose `identity.actorID` is the claimant. The claim timeout is application-configurable; the RECOMMENDED default is 30 seconds. A requester that restarts while its own claim is `running` and no longer performs the work MAY reset immediately.
- Actors other than the requester SHOULD NOT reset a request except by changing its inputs.

Deleting the modifier cancels the request.

The structural shapes of these fields are in `schemas/scene-fields-v1.schema.json`. Lifecycle resolution is exercised by the vectors in `conformance/generative-v1/manifest.json`, whose expected results conform to `schemas/generative-lifecycle-vector-v1.schema.json`.

### 3.7 Spatial-frame profile

Collaborators in one physical space each track the world in their own coordinate system. The spatial-frame profile records those coordinate systems and the measured relationships between them as ordinary durable `object` entities, so that each object keeps the coordinates its author gave it and every receiver can still place it. Operations that create frame records require the `spatialFrames.v1` feature.

#### Frames

A `frame` entity is one device's coordinate system. It is defined by a persistent root anchor on that device, so the same frame survives app restarts and relocalisation on that device. A frame record is an `object` create with `objectType = frame`, null `parentID`, identity `transform`, and a `createdAt`. Frame records are immutable: they are only created, never updated.

#### Object placement

A root object carries `frameID`, naming the frame it originated in. Its `anchorID` and `transform` are relative to an anchor in that frame. Only devices that share that frame's anchor system resolve them directly. A producer MAY also carry the object's pose in its origin frame for receivers that cannot resolve the anchor.

These origin-frame fields belong to the author. Calibration, alignment, and synchronization MUST NOT rewrite an object's `frameID`, `anchorID`, `transform`, or origin-frame pose. Only an explicit edit to the object changes them.

#### Frame links

A `frameLink` entity is the measured relationship (calibration) between two frames. It is an immutable `object` create with `objectType = frameLink`, null `parentID`, identity `transform`, `visible = false`, a `createdAt`, and:

| Field | Value | Meaning |
| --- | --- | --- |
| `frameA` | entity ID | First frame. |
| `frameB` | entity ID | Second frame. |
| `bInA` | matrix4 | Column-major transform mapping coordinates in `frameB` into `frameA`. |
| `alignmentMethod` | token | How the relationship was measured, for example `aprilTag`, `arkitCollaboration`, or `manual`. |

Frame links are used only to place objects that come from another frame. A newer link between the same pair of frames, in either direction, supersedes every older link between that pair. Newer means the greater operation stamp (section 5), not the greater `createdAt`. Receivers compose the surviving links into connected islands of frames and derive a frame-to-frame transform along them.

#### Receiver bindings

A receiver MAY bind an object from a foreign frame to one of its own local anchors, using the frame links to compute the placement. Such a binding is local presentation state. A receiver MUST NOT write it back as a change to the object's `frameID`, `anchorID`, or `transform`.

## 4. Acceptance and compatibility

Before accepting an operation, an endpoint checks it in this order:

1. structural schema validity;
2. envelope/operation space-ID equality and expected local space-ID equality;
3. operation-ID duplicate or collision;
4. supported operation schema version;
5. supported required feature tokens;
6. supported action and entity token; and
7. action-specific required identifiers.

An exact duplicate is idempotent. An accepted operation is appended exactly once. An unsupported or invalid operation MUST NOT modify materialized state, but its original representation MUST be retained in the operation log, a quarantine store, or a lossless forwarding layer.

Problem kinds are `unsupportedSchema`, `unsupportedAction`, `unsupportedEntity`, `unsupportedFeature`, `documentMismatch`, `invalidOperation`, and `operationIDCollision`. APIs may expose multiple problems for one operation. Human-readable problem text is non-normative.

## 5. Deterministic ordering

An operation stamp is the tuple `(seq, actor, op)`. Compare `seq` numerically, then `actor` by Unicode scalar value, then `op` by Unicode scalar value. The greater tuple wins a last-writer comparison.

Accepted operations are ordered with this deterministic algorithm:

1. Index the input set by `op`.
2. Mark all operations remaining and none emitted.
3. Select every remaining operation whose dependencies are either absent from the input set or already emitted.
4. Sort that ready set by ascending operation stamp and emit the entire set.
5. Repeat steps 3–4. If no operation is ready, sort every remaining operation by ascending stamp and emit it; this is the deterministic cycle fallback.

A dependency absent from the available input set does not block ordering. Receivers SHOULD request missing history, but MUST converge over the same available set. Dependencies only constrain order; they do not authorize an operation or change its stamp.

## 6. Materialized state and snapshots

Operations are the authoritative live-edit representation. A version 2 state snapshot is a compact, durable checkpoint of the same EditSpace state, not a second object or document format. A drawing MAY be persisted as a state snapshot followed by a committed operation tail. Ephemeral previews and presence MUST NOT be included.

Each entity is addressed by `(entity, target)` and contains:

- independent field registers;
- action-specific arguments;
- a set of same-kind entity links;
- the operation ID that created its current incarnation;
- an optional source ID; and
- an optional tombstone stamp.

Replay accepted operations in the order from section 5:

- A field write replaces its register only when the incoming stamp is greater than the register's stamp. Equal stamps are identical operations by construction.
- `create` on a missing target creates it. On a live target it applies field writes. On a tombstoned target, a `create` whose stamp is greater than the winning tombstone stamp restores the entity under the same ID as a new incarnation: it becomes the creator of that incarnation and starts a fresh field set and arguments, so registers from before the delete do not reappear. The tombstone is retained as the ordering record that rejects older creates. A `create` whose stamp is not greater than the tombstone stamp is unapplied.
- `update` on a missing or tombstoned target is unapplied. Otherwise it applies field writes.
- `delete` on a missing target is unapplied. Otherwise it stores the greater of the existing and incoming tombstone stamps.
- `duplicate` with a missing or tombstoned source is unapplied. Otherwise it creates/replaces target from the source's visible fields, overlays operation fields, clears inherited links and tombstone, records `source`, and uses the duplicate operation as creator.
- `link` or `unlink` with a missing source is unapplied. Otherwise it mutates the source's link set.
- An unknown or unsupported operation is unapplied.

Operation `args` are retained as action metadata. On create they initialize the entity arguments; on a create/update of a live entity, supplied keys replace earlier argument keys in replay order; on duplicate they initialize the new entity arguments. During operation replay they follow replay order. A version 2 snapshot records the resulting argument keys as stamped registers so independently produced checkpoints can be joined without losing concurrent values.

Unapplied operations remain preserved and reported in deterministic replay order. Implementations MUST NOT silently synthesize missing entities, dependencies, or extension semantics.

### 6.1 State snapshot v2

A state snapshot envelope has `kind = editspace-state-snapshot`, `v = 2`, a `doc` space identifier, and the required members `entities`, `tombstones`, and `applied`.

Each entity snapshot MUST contain its reference; field, argument, and link registers; creation and update operation IDs and stamps; and MAY contain a stamped source register. Visible argument and link values MAY also be included as compatibility projections, but the stamped registers are authoritative. A tombstone MUST contain the entity reference, deleting operation ID, and deletion stamp. `applied` is the set of operation IDs represented by the checkpoint.

Two snapshots can be joined only when their `doc` values match. Their deterministic join is:

1. Union entity references, tombstone references, and applied operation IDs.
2. For each tombstone reference, retain the value with the greater deletion stamp.
3. For each entity reference, retain the incarnation with the greater creation stamp. When creation stamps are equal, merge each field, argument, source, and link register independently by retaining the value with the greater stamp; retain the greater update stamp and its operation ID.
4. Derive visible source, arguments, and links from the winning registers. A link is visible only when its winning register has `isLinked = true`.

Snapshot join MUST be commutative, associative, and idempotent. A tombstone does not erase newer state during the join; materialization compares the tombstone and current incarnation stamps. Implementations MUST preserve tombstones and stamped false link registrations because discarding either can resurrect stale state.

## 7. Presence envelope

Presence is ephemeral and separate from durable operations. It MUST NOT enter the operation log or affect materialized shared-scene state.

A presence envelope contains `kind = editspace.presence`, `v = 1`, `doc`, and `presence`. The presence value contains:

| Member | Requirement | Meaning |
| --- | --- | --- |
| `identity.peerID` | REQUIRED | Stable presentation identity for a returning person/device. |
| `identity.actorID` | REQUIRED | Actor associated with durable operations. |
| `identity.displayName` | OPTIONAL | Untrusted presentation string or null. |
| `identity.color` | OPTIONAL | Untrusted presentation string or null. |
| `identity.avatarURL` | OPTIONAL | Untrusted presentation string or null. |
| `identity.attributes` | REQUIRED | Endpoint-defined JSON object. |
| `sessionID` | REQUIRED | Connection-scoped identifier. |
| `state` | REQUIRED | `active`, `idle`, `away`, or `offline`. |
| `sequence` | REQUIRED | Session-local monotonically increasing safe integer. |
| `selectedEntities` | REQUIRED | Array of `{kind, id}` hints. |
| `focus` | REQUIRED | Endpoint-defined JSON object. |
| `updatedAt` | REQUIRED | Sender timestamp. |
| `timeToLiveSeconds` | REQUIRED | Positive safe-integer expiry interval. |

A receiver retains only the greatest `sequence` observed for each `sessionID`. A non-expired `offline` record removes that session. Other records expire when receiver time is strictly later than `updatedAt + timeToLiveSeconds`. Authentication and authorization are outside the presence envelope and belong to the networking/session layer; presence identity is untrusted and grants no authority.

The presence envelope is transport-neutral. EditSpace network v1 endpoints that advertise the optional `application-messages` capability carry it as the UTF-8 JSON payload of the reserved `editspace.presence` channel. The networking specification defines capability gating, connection-state requirements, and malformed-payload behavior.

## 8. Synchronization and storage

An author MUST durably append locally before advertising an operation. A peer import is appended idempotently and SHOULD be queued for durable storage. A store import is appended idempotently and MAY be relayed. Relays MUST deduplicate by immutable operation ID to prevent loops.

Binary geometry, media, and other large values SHOULD be referenced by stable asset ID and integrity hash, then transferred outside the operation channel. Native platform types MUST NOT appear in protocol JSON.

## 9. Versioning and preservation

Envelope and operation schema versions evolve independently. A new optional member may be added compatibly when ignoring it preserves correct semantics. A semantic addition older endpoints must understand requires a feature token. An incompatible representation requires a new schema version and a documented migration.

Unknown members and unsupported operations SHOULD survive lossless forwarding. Implementations that decode into a lossy native model MUST also retain the original JSON whenever they may forward it.

## 10. Conformance

An implementation conforms to EditSpace v1 when it:

1. accepts every positive wire fixture and rejects every negative fixture for the stated reason;
2. produces the exact normalized result for every required conformance vector;
3. preserves unsupported data as required;
4. resolves every generative lifecycle vector listed in `conformance/generative-v1/manifest.json` to the exact expected lifecycle; and
5. emits its actual results in a report matching `schemas/conformance-report-v1.schema.json`, with one unique result for every required manifest entry. The protocol runner, not the implementation, determines whether those results pass.

Object key order is ignored when comparing JSON. Array order is significant unless a schema or vector explicitly identifies the array as a set. Conformance reports identify the exact protocol commit so results remain reproducible.
