# Feature Flag Governance and Lifecycle Specification

**Status**: Active (`2.3.0-rc`)  
**Last Verified**: `2026-12-26T11:10:38Z` (`50/50` active, `14` archived, `0` expired, `0` `.env.example` mismatches, `0` default diffs)  
**Authoritative Registry**: `shared/flags/feature-flag-registry.ts` (`50` active flags; owners: `squad-runtime`, `squad-tooling`, `squad-experiment`, `squad-core`)  
**Archived Modules Manifest**: `shared/flags/archived-modules-manifest.ts` (`14` archived entries)  
**CI Linter**: `scripts/check-flag-expiry.ts`

---

## 1. Principles

1. **Centralized Authority**: No `process.env.ENABLE_*` may be queried directly in React components. All reads must go through `featureFlagRegistry.isEnabled('FLAG_NAME')`.
2. **Strict Metadata**: Every flag definition must supply `default`, `phase`, `category`, `owner`, `behaviorWhenOff`, `createdAt`, `expiresAt`, and `description`.
3. **Fail-Closed Semantics**:
   - `503`: Return RFC 9457 Problem Details HTTP 503 error envelope.
   - `404`: Return route unmounted / not found.
   - `noop`: Transparent fallback or disabled optimization.
4. **Lifecycle Expiry**: Flags are not permanent architecture. New non-grandfathered flags obey the ADR-019 180-day maximum TTL and must be removed or promoted within their expiry horizon.
5. **Environment Parity**: All `50` active flags match `.env.example` exactly (`0` missing, `0` extra, `0` default mismatches).

---

## 2. API Usage

### 2.1 Reading a Flag
```typescript
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';

if (featureFlagRegistry.isEnabled('ENABLE_LEAN_BEAM')) {
  // Execute speculative tactic branch
}
```

### 2.2 React Component Hook
```typescript
import { useSyncExternalStore } from 'react';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';

export function MyComponent() {
  const flags = useSyncExternalStore(
    featureFlagRegistry.subscribe,
    featureFlagRegistry.getSnapshot
  );

  return flags.ENABLE_ACTIVITY_BAR ? <ActivityBar /> : null;
}
```

---

## 3. Linter and Verification

```bash
# Check flag expiry, ADR-019 TTL, default-off experiments, archived entries, and metadata completeness
npm run check-flag-expiry:strict
```
