# How Onshape behaves

This file lists the Onshape behavior Hawk Shop depends on, for anyone changing code that calls Onshape. Hawk Shop reaches Onshape with one server-side **API key pair**, never OAuth, so every entry here is about API-key access unless it says otherwise.

Each entry gives the fact, then a label, a source, and the code that relies on it:

- **documented**: Onshape's developer guide or its OpenAPI spec says so. The source is a link.
- **observed**: someone saw it in a real response. The source says when and how.
- **unverified**: the code assumes it, or another project reported it, and nobody has checked it with our key.

"Relied on by" names a module or function, not a path, so it survives file moves.

When you learn something about Onshape, add or correct the entry in the same PR as the code that relies on it. If Onshape proves an entry wrong, fix the entry and every module it lists.

Some entries come from [FRCDesignApp's ONSHAPE.md](https://github.com/frcdesign/FRCDesignApp/blob/main/docs/ONSHAPE.md). That app uses OAuth, so only facts that should hold for API keys are copied, and all of them stay **unverified** here until we see them ourselves.

**Every check against Onshape spends the team's annual allocation.** Tests mock `globalThis.fetch` and never call Onshape. Before making a real call to confirm an entry, get the go-ahead from whoever owns the key, and record what you saw here.

## Allocation and billing

- **The allowance is annual and set per plan.** EDU Enterprise gets 10,000 calls per enterprise per year. Other plans scale with users (Enterprise: 10,000 per full user; Professional: 5,000 per user; Free, Standard and EDU Student: 2,500 per user; EDU Educator, Pro and Discovery: 2,500 per company). Limits apply at the company level.
  - Label: documented
  - Source: [API Limits](https://onshape-public.github.io/docs/auth/limits/)
  - Relied on by: the Onshape gateway (`src/lib/onshapeApi/gateway.ts`: why staleness is preferred to a miss, and why `ONSHAPE_DAILY_CALL_LIMIT` serves expired cache rather than calling), Part Studio freshness (`partStudioFreshness`), `VERSION_TTL_MS`

- **The company "Red Hawk Robotics" has a 10,000-request yearly limit.** On 2026-11-09 the developer portal showed 9,345 / 10,000 requests used (93.45%), day 309 of 365 in the billing cycle, and a tracking start date of Feb 19, 2026. The start date had a warning icon next to it; what that means is unknown.
  - Label: observed
  - Source: observed 2026-11-09, Onshape developer portal, Overview tab, "Annual API limits", viewed by a team admin
  - Relied on by: the cache's design assumptions; nothing reads the limit at runtime

- **A personal account has its own 2,500-request yearly limit and its own billing cycle.** The same portal view showed "My account (personal)" at 0 / 2,500 requests, day 66 of 365.
  - Label: observed
  - Source: observed 2026-11-09, same portal view
  - Relied on by: nothing in code

- **Which of those two allocations our API key's calls are billed to.** The key belongs to a user, and the [API Limits](https://onshape-public.github.io/docs/auth/limits/) page says keys created under My Account Settings belong to the user. The personal count of 0 suggests the company is paying, but nobody has checked which settings page the key was made in.
  - Label: unverified
  - Source: inference from the 2026-11-09 portal view
  - Relied on by: every reading of the portal numbers against `/api/onshape/usage`

- **The team's plan is EDU Enterprise.** The company-wide 10,000 matches that plan's row on the limits page, where adding users does not raise it.
  - Label: unverified
  - Source: team knowledge, consistent with the 2026-11-09 portal view; the plan name was not seen
  - Relied on by: the cache's design assumptions

- **Running out returns 402 Payment Required, not 429.** It is not a window to wait out: requests stay rejected until the allocation resets.
  - Label: documented
  - Source: [API Limits](https://onshape-public.github.io/docs/auth/limits/), [Response Codes](https://onshape-public.github.io/docs/api-adv/errors/)
  - Relied on by: `assertOnshapeAllocation` and `onshapeErrorResponse` in `src/lib/onshapeApi/auth.ts` (every route answers a 402 as "Onshape API allocation used up"); `recordOnshapeRemaining`, which records a 402 even without the header

- **Only 2xx and 3xx responses count.** API-key calls that return 4xx or 5xx are not charged.
  - Label: documented
  - Source: [API Limits](https://onshape-public.github.io/docs/auth/limits/)
  - Relied on by: the Onshape gateway (a failed response is not counted or cached; a successful one is counted as soon as it arrives, before its body is read)

- **A followed 307 redirect is probably charged twice**: once for the 307 and once for the request to its destination, since 3xx counts. `recordOnshapeUsage` counts it once.
  - Label: unverified
  - Source: inferred from the rule above; never observed
  - Relied on by: nothing; the local tally may undercount if Onshape redirects often

- **Calls from Onshape's own browser and mobile clients don't count.** Students working in CAD do not spend the allocation; only API calls do.
  - Label: documented
  - Source: [API Limits](https://onshape-public.github.io/docs/auth/limits/)
  - Relied on by: nothing in code; it explains why Hawk Shop is the main spender

- **The developer portal is the only place to read the yearly count.** Its Overview tab shows one total per account, with no per-endpoint breakdown, and no API endpoint for it is known. The portal banner says all Onshape subscriptions have a yearly API limit and links to the limits docs.
  - Label: unverified (the totals were observed 2026-11-09; that no endpoint exists and no breakdown is offered elsewhere has not been checked)
  - Source: Onshape developer portal, Overview tab; [API Limits](https://onshape-public.github.io/docs/auth/limits/)
  - Relied on by: `onshape_api_usage` and `/api/onshape/usage`, which exist to answer "what is spending it"

- **Endpoints also have short-window rate limits that answer 429**, with `Retry-After` giving the seconds until that endpoint's counter resets. Onshape doesn't publish the limits and says they can change.
  - Label: documented
  - Source: [Response Codes](https://onshape-public.github.io/docs/api-adv/errors/), [API Limits](https://onshape-public.github.io/docs/auth/limits/)
  - Relied on by: nothing yet; no code retries a 429

- **`Retry-After` is sometimes missing from a 429.**
  - Label: unverified
  - Source: FRCDesignApp ONSHAPE.md (seen with OAuth)
  - Relied on by: nothing yet

### Remaining-calls header

- **Every response carries `X-Rate-Limit-Remaining`, the number of calls left to that endpoint in the current window.** Onshape describes it as a per-endpoint, per-window count, not the annual allocation.
  - Label: documented
  - Source: [Response Codes](https://onshape-public.github.io/docs/api-adv/errors/), the 429 section
  - Relied on by: `onshapeFetch`, which hands each final (non-3xx) response to `recordOnshapeRemaining`; `endpointFamily`, which keys the stored value per endpoint

- **With our API key, `GET /api/v6/users/sessioninfo` returned `x-rate-limit-remaining: 3000`.**
  - Label: observed
  - Source: observed 2026-11-09 13:55 UTC: one approved call with the team's API key (Basic auth, `access:secret`), HTTP 200
  - Relied on by: the `/onshape` page wording and `/api/onshape/usage` `remaining`

- **The header is not the annual allocation remaining.** On the same day the portal showed the company with 655 requests left (9,345 / 10,000) and the personal account with 2,500 left. The header's 3000 matches neither.
  - Label: observed
  - Source: observed 2026-11-09, the `sessioninfo` call above compared with the developer portal's "Annual API limits" overview
  - Relied on by: the `/onshape` page wording and `/api/onshape/usage` `remaining`

- **What the header does count is not settled.** It matches FRCDesignApp's figure of about 3,000 for one endpoint group (about 9,000 for the others, under OAuth), which points to a per-endpoint or per-window bucket, as the Response Codes page describes. Whether it goes down by one per call, whether endpoints share it, and when it resets have not been seen.
  - Label: unverified
  - Source: FRCDesignApp ONSHAPE.md; [Response Codes](https://onshape-public.github.io/docs/api-adv/errors/)
  - Relied on by: the UI wording rule below
  - TODO: record a second reading on the same endpoint and one on a different endpoint (for example the parts list) to see whether the count goes down per call and whether endpoints share it.

  So:
  - The UI says "Onshape reports N calls remaining" and never presents it as annual ("left this year", "of 10,000"). The yearly number comes only from the developer portal.
  - Store the value per endpoint family (`endpointFamily`: `parts`, `documents`, `thumbnails`, `metadata`, …), not as one global number, since different endpoints may report different buckets.

- **`X-Rate-Limit-Remaining` is the only rate-limit header.** Nothing names the limit or when it resets.
  - Label: unverified
  - Source: FRCDesignApp ONSHAPE.md (seen with OAuth)
  - Relied on by: `recordOnshapeRemaining`, which reads only this header

## Authentication and signing

- **Requests are signed with HMAC-SHA256.** The canonical string is method, `On-Nonce`, `Date`, `Content-Type`, URL path and query string, each followed by a newline and the whole string lowercased. The signature is the Base64 digest, sent as `Authorization: On <accessKey>:HmacSHA256:<signature>`.
  - Label: documented
  - Source: [API Keys](https://onshape-public.github.io/docs/auth/apikeys/)
  - Relied on by: `signedOnshapeHeaders`

- **The nonce must be at least 16 alphanumeric characters and unique per request; `Date` must be within 5 minutes of Onshape's clock.** We send 40 hex characters. A server with a drifting clock gets 401s.
  - Label: documented
  - Source: [API Keys](https://onshape-public.github.io/docs/auth/apikeys/)
  - Relied on by: `signedOnshapeHeaders`

- **The same key pair also works as HTTP Basic auth (`access:secret`).**
  - Label: observed
  - Source: observed 2026-11-09, the `sessioninfo` call above returned 200
  - Relied on by: nothing; the app always signs. Useful for one-off manual checks.

- **Some endpoints answer 307, and the redirected request needs its own `Authorization` header.** The server part of the URL can differ from the original.
  - Label: documented
  - Source: [API Keys](https://onshape-public.github.io/docs/auth/apikeys/), [Response Codes](https://onshape-public.github.io/docs/api-adv/errors/)
  - Relied on by: `onshapeFetch` (manual redirects, re-signs each hop, at most 5, only to `*.onshape.com`)

- **Onshape may answer 308 as well as 307.** `onshapeFetch` accepts both and rejects every other 3xx.
  - Label: unverified
  - Source: defensive assumption in `onshapeFetch`
  - Relied on by: `onshapeFetch`

- **Redirects and thumbnail hrefs only ever point at `*.onshape.com` over HTTPS.**
  - Label: unverified
  - Source: assumption behind the host allowlist
  - Relied on by: `isOnshapeUrl`, `onshapeFetch`, the thumbnail route's `?url=` form

- **A key belongs to the Onshape user who created it and works only on the stack it was created on.** A key from a company stack (`company.onshape.com`) fails on `cad.onshape.com`, and the reverse.
  - Label: documented
  - Source: [API Keys](https://onshape-public.github.io/docs/auth/apikeys/)
  - Relied on by: `onshapeOrigin` and `ONSHAPE_BASE_URL`; every CAD read and write runs with that user's document permissions

## Documents, workspaces, versions and microversions

- **Paths name a document, then a workspace (`w`), version (`v`) or microversion (`m`) and its id, then an element.** Writes always go to a workspace, because versions and microversions are immutable. Every edit creates a new microversion.
  - Label: documented
  - Source: [API Guide introduction](https://onshape-public.github.io/docs/api-intro/)
  - Relied on by: `partStudioFreshness` (parts at `v` or `m` are cached with no expiry and ignore change events), `fetchPartsFromOnshape`, `handlePartNumberUpdate` (defaults to `w`)

- **A version's name can be edited after it is cut**, even though its contents can't.
  - Label: unverified
  - Source: assumption in `VERSION_TTL_MS`
  - Relied on by: `VERSION_TTL_MS` (one week rather than never)

- **`POST /documents/d/{did}/versions` with `documentId`, `workspaceId` and `name` cuts a version of the workspace as it is now and returns it, including its `id`.** Omitting `microversionId` means the current state.
  - Label: documented (the endpoint and body); unverified (that our key may do it, and that the response's `id` can be read from at once)
  - Source: [Documents, Create a version](https://onshape-public.github.io/docs/api-adv/documents/); not yet called with our key
  - Relied on by: `releaseParts`, for a release from a workspace. The version belongs to the key's Onshape account, not the member; the card records the member.

- **A part keeps its `partId` in a version cut from its workspace.**
  - Label: unverified
  - Source: assumption in `releaseParts`
  - Relied on by: `releaseParts`, which finds each part again in the new version. If it's wrong, every part is refused with "changed in Onshape" and no card is made.

## Parts and metadata

- **The Part Studio parts list takes `withThumbnails`, which is not supported at a microversion.**
  - Label: documented
  - Source: Onshape OpenAPI spec, `getPartsWMVE` (`src/lib/onshapeApi/generated/types.gen.ts`)
  - Relied on by: `fetchPartsFromOnshape` (asks for thumbnails at every `wvm`)

- **Each part in the parts list carries a `microversionId`.**
  - Label: documented
  - Source: Onshape OpenAPI spec, `BTPartMetadataInfo.microversionId` (`src/lib/onshapeApi/generated/types.gen.ts`)
  - Relied on by: the release action (`onshape_microversion_id`), the thumbnail route's `partRowKey`, the Part Studio fingerprint behind webhook upkeep (`partStudioFingerprint`)

- **`includeFlatParts=true` also lists a sheet metal part's flattened body, with `isFlattenedBody: true` and the folded part's id in `unflattenedPartId`.** Hawk Shop asks for it on the parts read it already makes, so knowing a part is sheet metal costs nothing extra.
  - Label: documented (the parameter and fields exist); unverified (that every sheet metal part gets a flat body, and that `unflattenedPartId` equals `partId`)
  - Source: Onshape OpenAPI spec, `getPartsWMVE` and `BTPartMetadataInfo`, read 2026-12-22; the spec doesn't describe the parameter
  - Relied on by: `foldFlatParts` in Part Studio freshness, which drops the flat bodies and marks the folded part `hasFlatPattern`. Version reads cached before this parameter was added never expire and carry no flat bodies, so sheet metal in those versions is treated as a solid, and a bent metal part there is suggested for the CNC router.

- **`GET /partstudios/{...}/massproperties?massAsGroup=false` answers for every part in one call**, as `bodies` keyed by part id, in SI units, with `principalInertia` about the part's centroid. A part without density has no mass.
  - Label: documented (the endpoint, its fields and that parts need density); unverified (that the keys equal `partId`, and that the moments are about the centroid)
  - Source: Onshape OpenAPI spec, `BTMassPropertiesBulkInfo`, and the [Part Studios API guide](https://onshape-public.github.io/docs/api-adv/partstudios/), read 2026-12-22
  - Relied on by: `partThicknesses`, which picks the fiber laser or CNC router for metal solids. If the keys differed, metal solids would get no suggestion.

- **A part's custom properties arrive in the parts read as `customProperties`, a map of strings.** The spec doesn't say whether the keys are property names or ids, or whether a list property gives its label or its stored value.
  - Label: documented (the field); unverified (keys, and list values)
  - Source: Onshape OpenAPI spec, `BTPartMetadataInfo.customProperties`, read 2026-12-22
  - Relied on by: `namedProcesses`, which ignores the keys and matches values against process names. Give a list property's entries the same label and value.

- **`GET /assemblies/{...}/bom?indented=false&generateIfAbsent=true` answers with an assembly's flattened bill of materials in one call.** Each row maps header ids to cells in `headerIdToValue` and names its part in `itemSource` (`documentId`, `elementId`, `partId`, `wvmType`, `wvmId`, `configuration`, `isStandardContent`). Items excluded from the BOM are left out unless `includeExcluded` is set.
  - Label: documented (the endpoint, its parameters and field names); unverified (that flattened quantities are totals across subassemblies, how cells are encoded, that a linked part has `wvmType: "v"` with its version in `wvmId`, and that `configuration` is empty for the default one)
  - Source: Onshape OpenAPI spec, `getBillOfMaterials` and `BTBillOfMaterialsInfo` (`src/lib/onshapeApi/generated/types.gen.ts`), read 2026-12-29. The API guides don't describe it.
  - Relied on by: `assemblyParts`. It finds columns by property name or title, accepts text, number or named-object cells, and answers null for a quantity that isn't a whole number. If a linked part's version came another way, that part would show no Part Studio link and couldn't be released from the assembly. Releasing never trusts the BOM: `releaseFromDocument` checks each part in its Part Studio.

- **A part's `microversionId` changes when that part changes and only then;** edits to other parts in the same Part Studio leave it alone.
  - Label: unverified
  - Source: #48 and FRCDesignApp's microversion-keyed caching (seen with OAuth)
  - Relied on by: the thumbnail route's microversion-keyed rows, and webhook upkeep, which treats a changed fingerprint as a change to the document. If microversions failed to change on an edit, upkeep would miss that evidence; if they changed without an edit, it would suspect a webhook that works, costing at most one list call a day. For thumbnails: if it changed on every Part Studio edit, thumbnails would refetch more often than needed but never go stale; if it failed to change on a geometry edit, the connector would keep showing the old picture. Cards keep their release microversion regardless.

- **Part metadata is read with `getWMVEPMetadata` and written with a body of `jsonType: "metadata-part"` and a `properties` array of `{ propertyId, value }`.** The part-number property is found by name ("Part number") in the read.
  - Label: documented
  - Source: [Metadata](https://onshape-public.github.io/docs/api-adv/metadata/)
  - Relied on by: `handlePartNumberUpdate`

- **The part-number property can also be recognized by a `propertyId` containing `partnumber` or `part_number`.**
  - Label: unverified
  - Source: fallback in `isPartNumberProperty`
  - Relied on by: `handlePartNumberUpdate`

- **The OpenAPI spec types the metadata write body as a string, but Onshape expects the JSON object.** Pre-serializing it encodes it twice.
  - Label: unverified
  - Source: comment in `handlePartNumberUpdate`; no dated observation
  - Relied on by: `handlePartNumberUpdate`

- **Reading metadata with computed properties is slow.**
  - Label: unverified
  - Source: FRCDesignApp ONSHAPE.md (seen with OAuth)
  - Relied on by: nothing; worth knowing before calling it per part

## Thumbnails

Onshape's developer guide has no thumbnails page; the endpoints are only in the OpenAPI spec.

- **A part's `thumbnailInfo` in a parts read (`withThumbnails=true`) gives one href per size, `https://cad.onshape.com/api/thumbnails/<40-hex id>/s/<size>`, for sizes `600x340`, `300x300`, `300x170` and `70x40`.** The href names no document, element or part; `thumbnailInfo.id` is the same 40-hex id, and `thumbnailInfo.href` (`/api/thumbnails/<id>?t=<ms>`) is the size list.
  - Label: observed
  - Source: observed 2026-11-09 ~14:40 UTC with the production API key, HMAC-signed through `onshapeFetch`, against the public "Fasteners" document (`77461d97…`, Part Studio "Ziptie")
  - Relied on by: the connector and the release action (release with the `300x300` href, via `partThumbnailHref`); `findStoredThumbnail` (a microversion row only answers the URL it was fetched from, because the href can't be checked against caller-supplied part ids)

- **Part thumbnails can also be fetched from `/api/v10/thumbnails/d/{did}/{wvm}/{wvmid}/e/{eid}/p/{pid}?outputFormat=PNG&pixelSize=300`.** That part-level path is not in the OpenAPI spec the generated client was built from, which lists element and document thumbnails only.
  - Label: unverified
  - Source: URL formerly built by `uploadOnshapeThumbnail` and the release action's fallback, both removed
  - Relied on by: nothing

- **The thumbnail hrefs in the parts list point at `cad.onshape.com`, and an API-key-signed GET returns the PNG.** An unsigned request was not tried.
  - Label: observed
  - Source: observed 2026-11-09 ~14:40 UTC with the production API key, HMAC-signed through `onshapeFetch`, against the public "Fasteners" document (`77461d97…`, Part Studio "Ziptie")
  - Relied on by: `/api/onshape/thumbnail`

- **Fetching one size (`…/s/300x300`) returns that PNG. The size-list href (`/api/thumbnails/<id>`) returns JSON describing every size, not an image.** So requesting a single size is already what Hawk Shop does; there is no "list of sizes" image request to avoid.
  - Label: observed
  - Source: observed 2026-11-09 ~14:40 UTC with the production API key, HMAC-signed through `onshapeFetch`, against the public "Fasteners" document (`77461d97…`, Part Studio "Ziptie")
  - Relied on by: `partThumbnailHref` (picks the `300x300` href)

- **A thumbnail image answers 200 to `Accept: */*` and to `Accept: image/png` (same bytes and ETag), and 406 "Request not acceptable." to `Accept: application/json`.** The signer sends `application/json` unless the caller sets an `Accept`, so image fetches must set one. The image response carries `Cache-Control: must-revalidate,no-cache,no-store` and an `ETag`.
  - Label: observed
  - Source: observed 2026-11-09 ~14:40 UTC with the production API key, HMAC-signed through `onshapeFetch`, against the public "Fasteners" document (`77461d97…`, Part Studio "Ziptie")
  - Relied on by: `/api/onshape/thumbnail` (sends `Accept: */*`)

- **A thumbnail fetch counts against the allocation like any other API call.** It follows from "API-key calls that return 2xx or 3xx count", but no one has seen it on Onshape's usage page. #55 records observations here.
  - Label: unverified
  - Source: inferred from [API Limits](https://onshape-public.github.io/docs/auth/limits/)
  - Relied on by: the shared `part_thumbnails` cache keyed by source URL, the gateway's single-flight for concurrent misses, the `thumbnail` usage label

- **A thumbnail at a fixed version never changes,** so one stored copy per source URL is safe to keep forever.
  - Label: unverified
  - Source: assumption in the thumbnail route
  - Relied on by: `/api/onshape/thumbnail`, `deleteCardImage` (leaves `thumbnails/` alone because cards share them)

- **Whether a part's thumbnail href (its 40-hex id) changes when the part's geometry changes.** Two readings are possible: the id is per part, so the same URL serves a new picture after an edit; or it is per rendering, so an edit yields a new URL. Hawk Shop handles both: thumbnails are keyed by microversion _and_ URL. Released cards keep their release href, so the question only affects connector rows.
  - Label: unverified
  - Source: needs a geometry edit to observe, which was not made on 2026-11-09
  - Relied on by: `/api/onshape/thumbnail` (`findStoredThumbnail`)

- **A thumbnail that is still rendering answers 404 to `Accept: */*`.** (FRCDesignApp also saw 406 for `image/*`; for a rendered per-part thumbnail we saw `image/png` succeed.)
  - Label: unverified
  - Source: FRCDesignApp ONSHAPE.md (seen with OAuth); needs a geometry edit to observe, not made on 2026-11-09
  - Relied on by: nothing yet; #56

- **The version form of the element thumbnail endpoint is unreliable; the workspace form is reliable.**
  - Label: unverified
  - Source: FRCDesignApp ONSHAPE.md (seen with OAuth)
  - Relied on by: nothing yet; relevant to #55

Not Onshape behavior, but often mistaken for it: card `image_url` values written by older releases are Hawk Shop proxy URLs (`/api/onshape/thumbnail?url=<onshape url>`). The thumbnail route unwraps them to the real Onshape URL before looking up the cache.

## Webhooks

Hawk Shop registers one webhook per document whose workspace it reads, and keeps it registered. `POST /api/onshape/webhook` marks a document's cached workspace (`wvm=w`) Part Studio reads stale when Onshape reports a change, so the connector sees the edit within the refresh window instead of waiting out `ONSHAPE_CACHE_TTL_SECONDS`.

**Part Studio freshness** (`src/lib/onshapeApi/partStudioFreshness.ts`, covered through the parts, webhook and actions routes in `tests/part-studio-freshness.test.ts`) owns the parts cache key, the TTL for each scope and every reason a read goes stale. No caller builds a Part Studio key by hand.

- **Mark stale with a floor.** A change event doesn't delete reads. A matching workspace read's expiry moves to `min(current expiry, max(now, fetched + window))`, where the window is `ONSHAPE_MIN_REFRESH_SECONDS` (a positive integer; default 300, and anything else keeps the default). A read younger than the window stays in use until it reaches the window; an older one is due at once. Repeated events never push expiry later and never cause a read by themselves, so a burst of CAD edits costs at most one parts read per Part Studio per window, and nothing for a document nobody opens.
- **Reads in flight are detached** when a change event matches them, so a read that started before the edit returns to its caller but is not stored.
- **Element scope.** When a delivery names an element, only that element's workspace reads are marked. A delivery with no `elementId`, an empty one or Onshape's all-zero placeholder marks every workspace read of the document. `createversion` and `metadata` deliveries follow the same rule. An edit in one Part Studio that changes another through a derived feature is not seen in the other until its own expiry or a delivery that names it.
- **Write-through.** When Onshape accepts a part-number write, the module sets that part's `partNumber` and its part-number property in the cached read and sets its fetch time to now, so the next connector read shows the number with no extra parts read. Expiry never moves later (`min(current expiry, now + TTL)`): a read a change event already marked stale stays stale, because that event may have changed more than the part number. With nothing cached, nothing is fetched. If verification then disagrees or fails, the cached read is discarded. The browser updates its own parts query data the same way instead of refetching.
- **Refresh button.** The connector's Refresh re-reads Hawk Shop's cache. It never forces an Onshape read by itself.

Workspace cache policy (`workspaceTtlMs`, covered by mocked route reads in `tests/onshape-workspace-ttl.test.ts`):

- The default is 86,400 seconds (24 hours) only when `onshapeWebhookSettings()` returns configured settings: a nonblank secret and an HTTP(S) base URL. Missing, blank or invalid settings keep the 300-second (five-minute) default.
- A finite, positive `ONSHAPE_CACHE_TTL_SECONDS` overrides either default, including fractional seconds. Unset, blank, nonnumeric, zero, negative or non-finite values use the applicable default. Leave the example override commented out to use automatic defaults.
- Version and microversion parts reads still never expire, and change events leave them alone. The TTL limits staleness if a delivery is missed; a change event can only bring expiry earlier. Persisted entries keep the expiry written when fetched, so configuration changes apply on the next cache fill.

The 24-hour default is a Hawk Shop policy authorized for #59, not an observation of Onshape reliability. Production delivery after CAD edits and re-registration of dropped webhooks remain unverified. Configuration alone selects the default; it does not prove the callback is reachable or deliveries are healthy. Operators can set an explicit shorter TTL while assessing `/onshape` webhook state and the usage tally.

How the receiver behaves (Hawk Shop's own contract, covered by `tests/onshape-webhook.test.ts` and `tests/runtime.test.ts`):

- Enabled only when `ONSHAPE_WEBHOOK_SECRET` and `ONSHAPE_WEBHOOK_BASE_URL` are both set (`onshapeWebhookSettings`). Otherwise every request gets 404.
- The callback URL is `<ONSHAPE_WEBHOOK_BASE_URL>/api/onshape/webhook?secret=<ONSHAPE_WEBHOOK_SECRET>` (`onshapeWebhookCallbackUrl`). The secret is compared in constant time (`isOnshapeWebhookSecret`). A missing or wrong secret gets the same empty 404 as a disabled route.
- With the right secret every delivery gets an empty 200, even one it ignores, because a non-200 cancels a new registration. `onshape.model.lifecycle.changed`, `onshape.model.lifecycle.createversion` and `onshape.model.lifecycle.metadata` run `partStudioFreshness.changed(documentId, elementId?)` inline. It marks that document's workspace rows stale (only the named element's when there is one) and detaches their in-flight reads. Version and microversion entries and other documents stay cached. Other events, including `webhook.register`, change nothing.
- No debounce. The refresh window's floor does that job: repeated events never bring a read forward, and single-flight collapses concurrent reads into one upstream call.
- The middleware exempts exactly `POST /api/onshape/webhook` from Suite identity and the same-origin check. A trailing slash, subpath, neighbouring path or other method still needs identity. The response carries no shop data.
- Any authenticated delivery that names a `documentId` runs `onshapeWebhookUpkeep.deliverySeen`, which sets that document's `last_event_at`, pings included.

How registration and upkeep behave (`src/lib/onshapeApi/webhooks.ts`, covered by `tests/onshape-webhook-registration.test.ts` and `tests/onshape-webhook-upkeep.test.ts`):

- After a successful **workspace** parts read, `onshapeWebhookUpkeep.ensure(documentId)` registers a webhook if the `onshape_webhooks` table has no row for that document. It isn't awaited, so it never slows or fails the read. Later reads cost one SQLite lookup. A failed registration writes no row, so the next read tries again. Version and microversion reads register nothing: their cache entries never go stale.
- The registration body is `{ events: ONSHAPE_DOCUMENT_CHANGE_EVENTS, filter: "{$DocumentId} = '<id>'", options: { collapseEvents: false }, url: <callback URL>, isTransient: false }`. The row records `callback_hash`, a SHA-256 of that callback URL. The URL carries the secret, so only the hash is stored.
- Upkeep runs on evidence, never on a clock. Boot makes no Onshape calls and there is no daily check. Upkeep has three inputs, each with one call site:
  - `ensure(documentId)`, from `fetchPartsFromOnshape` after every workspace read;
  - `deliverySeen(documentId)`, from the webhook route;
  - `workspaceObserved(documentId, elementId, fingerprint)`, from `partStudioFreshness.get` after a workspace read that reached Onshape. The gateway's `onUpstream` option is called only by the read that paid for the Onshape call; a cache hit or a read that shared another's call doesn't count. The fingerprint (`partStudioFingerprint`) is a SHA-256 of the parts' ids and microversions. Each Part Studio's latest fingerprint and observation time are stored in the row's `observed_part_studios` (JSON keyed by element), so reads of a document's different Part Studios aren't compared with each other. The first read comes before registration; its observation is held in memory and saved with the new row.
- A repair pass is due when:
  - **a delivery was missed**: a Part Studio's fingerprint differs from its previous upstream read and the document's `last_event_at` is not later than that read; or
  - **the callback changed**: the row's `callback_hash` differs from the current settings' callback, for example after changing `ONSHAPE_WEBHOOK_BASE_URL` or the secret. The next `ensure` or observation of that document notices. Rows from before callbacks were recorded adopt the current hash without a pass, because the old daily check kept them pointed at the configured callback. An install whose `ONSHAPE_WEBHOOK_BASE_URL` (or secret) changed before this upgrade, after the last daily check, adopts the new hash while Onshape still holds the old callback; expect the next missed-delivery pass to repair it.
- A due pass starts at most once per 24 hours (`WEBHOOK_REPAIR_INTERVAL_MS`). It is skipped while another runs or while the daily ceiling is reached; a skipped pass doesn't use up the day. Its start time, reason and document are recorded in the single `onshape_webhook_upkeep` row before any call, so a pass that fails still counts and the limit survives a restart. It runs in the background and never blocks the read that found the evidence.
- A pass lists the key's webhooks (`GET /api/v6/webhooks`, following `next`) and then:
  - registers again any tracked webhook that is missing, and replaces one whose URL carries an old secret or base URL (delete, then register). URLs are compared by origin, path without a trailing slash, and `secret`, so an equivalent form of the same callback is left alone;
  - deletes listed webhooks that deliver to this app's webhook path but aren't tracked, such as duplicates left after a lost database;
  - leaves webhooks that deliver anywhere else alone;
  - sets `last_checked_at` and the current `callback_hash` on every row, only after the whole pass succeeded.
- With no tracked documents, a pass makes no calls. A document that is never read never produces evidence.
- Calls go through the Onshape gateway and are tallied as `webhook-register`, `webhook-list` and `webhook-delete` in `/api/onshape/usage`. They're never cached. Failures aren't counted, like every other call. Once `ONSHAPE_DAILY_CALL_LIMIT` is reached they're refused, and a later read tries again.
- With webhooks disabled, nothing registers, lists, deletes or records observations.
- `/onshape` and the `webhooks` field of `/api/onshape/usage` show `disabled`, or the registered document count, the latest `last_event_at`, the latest `last_checked_at`, and the last repair pass's time, reason (`missed-delivery` or `callback-changed`) and document.

**Gateway route.** The Suite gateway authorizes every Shop request, so Onshape's deliveries never reach the app until the gateway forwards this one path without `authorize`. In the Shop site block of the Suite Caddyfile (see `deploy/hawk-suite-auth.patch`), add this before the catch-all `handle`, after `import clear-suite-identity`:

```caddy
@shop-onshape-webhook {
    method POST
    path /api/onshape/webhook
}
handle @shop-onshape-webhook {
    reverse_proxy hawk-shop:3000
}
```

Caddy's `path` matcher without a `*` is exact, so `/api/onshape/webhook/` and subpaths still go through `authorize`. Identity headers are already cleared, so the app sees an anonymous request. Set `ONSHAPE_WEBHOOK_BASE_URL` to the public origin of that site (for example `https://shop.<domain>`). `deploy/hawk-suite-auth.patch` doesn't include this route yet; add it, with a routing check, when webhooks are turned on.

- **Webhooks are registered with `POST /api/v6/webhooks`.** Onshape immediately sends a `webhook.register` notification, and if the endpoint doesn't answer 200 the registration is cancelled. HTTPS endpoints need a certificate from a recognized CA.
  - Label: documented
  - Source: [Webhooks](https://onshape-public.github.io/docs/app-dev/webhook/)
  - Relied on by: the webhook route (answers 200 to every authenticated delivery); `onshapeWebhookUpkeep.ensure`. Registration only happens during a parts read or a repair pass, so the listener is always up to answer the ping.

- **The registration response is 200 with the webhook as JSON, including its `id`, `href`, `isTransient`, `droppedEventCount`, and `url` exactly as sent.** Onshape accepted all three of `ONSHAPE_DOCUMENT_CHANGE_EVENTS` as event names.
  - Label: observed
  - Source: observed 2026-11-09 14:40 UTC, one `POST /api/v6/webhooks` with the production API key, Hawk Shop's registration body, and a callback on an unresolvable `.invalid` host
  - Relied on by: `onshapeWebhookUpkeep.ensure` (a response without `id` counts as a failed registration)

- **A registration whose callback can't be reached still answers 200, and the webhook is gone within a minute** (`GET /api/v6/webhooks/{id}` → 404, and it isn't listed). This matches the documented cancellation after a failed `webhook.register` ping.
  - Label: observed
  - Source: the registration above, followed by a list and a GET by id about a minute later
  - Relied on by: the repair pass, which registers again any webhook that vanished. A deployment whose callback Onshape can't reach gets no deliveries, so every change looks like a missed delivery and costs a pass a day; `ONSHAPE_WEBHOOK_BASE_URL` must be reachable from the internet.

- **`GET /api/v6/webhooks` rejects `limit` above 20 with 400 ("must be less than or equal to 20"). With `limit=20` and no `company` or `user` parameter it answers 200 with `{ href, items, next, previous }`, `next` null on the last page.**
  - Label: observed
  - Source: observed 2026-11-09 14:40 UTC with the production API key; the key had no live webhooks, so `items` was empty
  - Relied on by: the repair pass (`limit=20`, follows `next`)

- **The listing includes the key owner's live webhooks, each with its `url`, and `DELETE /api/v6/webhooks/{webhookid}` removes one.**
  - Label: unverified
  - Source: Onshape's API Explorer (Webhook endpoints). Not yet seen: the only webhook registered on 2026-11-09 was dropped before it could be listed or deleted, because its callback was unreachable.
  - Relied on by: the repair pass. If the listing omits `url`, a listed webhook is treated as healthy and strays aren't detected.

- **The `filter` `{$DocumentId} = '<id>'` limits a webhook to one document.**
  - Label: documented
  - Source: [Webhooks](https://onshape-public.github.io/docs/app-dev/webhook/) (filter examples)
  - Relied on by: `onshapeWebhookUpkeep.ensure`

- **Onshape drops webhooks without notice**, even non-transient ones.
  - Label: unverified
  - Source: FRCDesignApp's `ensureWebhook` re-registers for this reason (seen with OAuth)
  - Relied on by: the evidence-driven repair pass

- **The endpoint must be one Onshape can call.** Hawk Shop sits behind the Suite gateway, so the webhook route needs a public path that bypasses Suite sign-in.
  - Label: documented
  - Source: [Webhooks](https://onshape-public.github.io/docs/app-dev/webhook/)
  - Relied on by: the middleware exemption and the gateway route above

- **Deliveries are JSON bodies with `event` and `documentId` fields** (also `workspaceId`, `webhookId`, `messageId`, `timestamp`).
  - Label: unverified
  - Source: example notifications on the [Webhooks](https://onshape-public.github.io/docs/app-dev/webhook/) page; no delivery has been seen with our key
  - Relied on by: the webhook route

- **`onshape.model.lifecycle.changed` deliveries carry an `elementId` field.** The documented example lists `timestamp`, `event`, `workspaceId`, `elementId`, `webhookId`, `messageId`, `data`, `documentId` and `versionId`, with the placeholder `000000000000000000000000` as its value.
  - Label: documented
  - Source: [Webhooks, Example Notifications](https://onshape-public.github.io/docs/app-dev/webhook/#example-notifications), read 2026-11-14
  - Relied on by: the webhook route (passes `elementId` to `partStudioFreshness.changed`)

- **That `elementId` names the Part Studio that was edited** (rather than being empty or a placeholder on real edits), and whether an edit to one element ever arrives naming a different one.
  - Label: unverified
  - Source: the documented example only shows a placeholder; no delivery has been seen with our key
  - Relied on by: `partStudioFreshness.changed` element scoping. The route treats a missing, empty or all-zero `elementId` as the whole document, so a delivery without a real element id can't leave a Part Studio stale past the window.

- **Whether `onshape.model.lifecycle.createversion` and `onshape.model.lifecycle.metadata` deliveries carry `elementId`.** The Webhooks page shows no example payload for either (`metadata` isn't mentioned at all).
  - Label: unverified
  - Source: [Webhooks](https://onshape-public.github.io/docs/app-dev/webhook/), read 2026-11-14
  - Relied on by: the webhook route, which scopes them by `elementId` when present and marks the whole document otherwise

- **Onshape keeps the callback URL's query string when it delivers**, so the secret arrives with every notification.
  - Label: unverified
  - Source: FRCDesignApp puts its token in the URL the same way (seen with OAuth)
  - Relied on by: `isOnshapeWebhookSecret`, `onshapeWebhookCallbackUrl`

- **`onshape.model.lifecycle.metadata` fires when part properties such as the part number change.**
  - Label: unverified
  - Source: event name in Onshape's webhook event list; not seen with our key
  - Relied on by: the webhook route's handled-events list

- **Webhooks are transient by default and are deleted after a period without events** unless registered with `isTransient: false`. Onshape keeps delivering until the endpoint errors or stops responding for a long time.
  - Label: documented
  - Source: [Webhooks](https://onshape-public.github.io/docs/app-dev/webhook/)
  - Relied on by: `onshapeWebhookUpkeep.ensure` (registers with `isTransient: false`)

- **`onshape.model.lifecycle.changed` fires on workspace edits and `onshape.model.lifecycle.createversion` when a version is cut.**
  - Label: documented
  - Source: [Webhooks](https://onshape-public.github.io/docs/app-dev/webhook/) (event names in its examples)
  - Relied on by: the webhook route's handled-events list (`ONSHAPE_DOCUMENT_CHANGE_EVENTS`)

- **Whether webhook deliveries or registrations count against the allocation.**
  - Label: unverified
  - Source: not stated on the Webhooks page
  - Relied on by: nothing; registration, listing and deletion are tallied as calls in case they do

- **Deliveries are not signed**, so a webhook URL needs its own secret token.
  - Label: unverified
  - Source: FRCDesignApp ONSHAPE.md (seen with OAuth)
  - Relied on by: `isOnshapeWebhookSecret` (the secret in the callback URL is the only check)

## Errors

- **Status codes:** 401 means authentication failed, including a key for a different stack. 403 means the key or document permissions don't allow the operation, for example a read-only key on a POST. 404 means the resource doesn't exist. 402 and 429 are covered under [Allocation and billing](#allocation-and-billing).
  - Label: documented
  - Source: [Response Codes](https://onshape-public.github.io/docs/api-adv/errors/)
  - Relied on by: `createErrorResponse` (part-number release), the parts and version routes' error mapping

- **A version that can't be read usually means a credentials problem rather than a missing version**, so the version route never caches a miss.
  - Label: unverified
  - Source: comment in the version route
  - Relied on by: `/api/onshape/version`

- **Error bodies carry the message in `message`.**
  - Label: unverified
  - Source: defensive handling in the Onshape gateway (`failureDetail`), which falls back to the first 200 characters of the body
  - Relied on by: `OnshapeRequestError.detail`, shown in part-number failures

Hawk Shop's own codes are separate: a missing key pair returns 409 from Hawk Shop (`OnshapeConfigurationError`), and a Suite sign-in failure returns 401. Neither comes from Onshape.

## Release checks

`GET /api/onshape/release` (`releasePanel`) returns everything the panel shows
from one cached parts read plus Hawk Shop's own tables, and one cached mass
properties read when a metal solid needs its thickness. It runs the release
checks and fills in each part's processes, quantity and project. Processes come
from the first of these that answers:

1. a custom Onshape property whose whole value is process names, such as
   `CNC Router` or `Fiber Laser, Press Brake` (`namedProcesses`);
2. the last release of the same part number, unless its material changed;
3. `inferProcesses`: sheet metal is laser cut and bent, printable plastics are
   printed, polycarbonate, acetal and HDPE are routed, acrylic and wood go to
   the CO2 laser. A metal solid under 3/16" thick goes to the fiber laser, and
   any other to the CNC router. Part names are never used.

Thickness (`partThicknesses`) is one call for the whole Part Studio, made only
when a metal solid has neither a named process nor an earlier release. Versions
keep the answer forever; a workspace reads it again only after a part changes.
It comes from the moments of inertia, so it is exact for a flat plate, and close
to the smallest overall dimension for anything else: a thin-walled tube counts
as thick. If the read fails, or the material has no density, the member picks.

The project comes from Onshape's built-in Project property when every part that
sets it agrees and it names an open project, else from the document's last
release.

`POST /api/onshape/release` (`releaseParts`) checks every part again on the
server, then makes the cards. Every card comes from a version. From a workspace
it cuts one first and reads the parts back from it: two calls however many parts
are released, admitted together by one budget check. Parts are checked before
the version is cut, so a refused release leaves nothing in Onshape. A part whose
number or material differs in the new version is refused, because the member
approved something else. If the read after the cut fails, the version stays and
no card is made. A part number that already has a card needs `again: true`. An
unknown project or process is refused before the version is cut.

Releasing a whole assembly (`releaseFromDocument`, MCP only) runs the same checks
over several Part Studios. Those of one workspace share a version: one cached
parts read each, then one version and one read each from it, admitted together
by one budget check. If one Part Studio can't be read back, only its parts fail.
Finding what to release costs one BOM read for the whole assembly
(`assemblyParts`), kept 15 minutes for a workspace and forever for a version.

The MCP tools `get_part_studio` and `release_parts` call the same two functions
as the panel, so they cost and check the same (see [mcp.md](mcp.md#tools-and-workflow)).

The page sends the panel's data with the HTML when the Part Studio is cached.
Otherwise it starts the read while the page loads, and the panel's own request
shares it. Board events don't refresh the panel, since a refresh can cost a parts
read. Already released parts stay folded, so their thumbnails aren't fetched.

The older `addCard` action still releases one part from a version and runs the
same checks; the panel no longer uses it. Local manufacturing cards without any
CAD coordinates still need only Suite identity. Partial CAD coordinates are
rejected. No check requests additional metadata, geometry or mass properties; only the
process suggestion reads mass properties.

Placeholder material names default to `Unknown`, `Default` and `Generic`,
matched after trimming and ignoring case. Callers can replace or disable that
list with `ReleaseCheckContext.placeholderMaterials`. Both actions save
only warning-level issues in the card's nullable `release_issues` JSON column.
Clean releases and local manufacturing cards store null. These are snapshots
of the server checks at release time: later workspace reads and card edits
never recompute or replace them. The board shows a warning count, full messages
and fixes in card details, and a "Has warnings" filter that combines with search
and process filters.
