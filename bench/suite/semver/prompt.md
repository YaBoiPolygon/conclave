Write `solution.mjs`, an ES module exporting `satisfies(version, range)` returning a boolean, like npm's.

- Versions are `MAJOR.MINOR.PATCH`, optional `-prerelease` and `+build`. Build is ignored. An invalid version returns `false`; an invalid range throws an `Error`.
- A range is one or more sets joined by `||`. A set is comparators separated by spaces, all of which must hold. An empty set or `*` matches every version without prerelease.
- Comparators: `=`, `>`, `>=`, `<`, `<=` or none (equal), with a full or partial version. In partial versions, missing parts or `x`, `X`, `*` are wildcards. Spaces may follow the operator.
- Partial versions: `1.2` means `>=1.2.0 <1.3.0`; `>1.2` means `>=1.3.0`; `>1` means `>=2.0.0`; `<=1.2` means `<1.3.0`; `<1.2` means `<1.2.0`; `>=1.2` means `>=1.2.0`. `>*` and `<*` match nothing.
- `~1.2.3` is `>=1.2.3 <1.3.0`; `~1.2` is `1.2`; `~1` is `1`.
- `^1.2.3` is `>=1.2.3 <2.0.0`; `^0.2.3` is `>=0.2.3 <0.3.0`; `^0.0.3` is `>=0.0.3 <0.0.4`; `^0.0` is `>=0.0.0 <0.1.0`; `^0` is `>=0.0.0 <1.0.0`; `^1.2` is `>=1.2.0 <2.0.0`.
- Hyphen ranges: `1.2 - 2.3.4` is `>=1.2.0 <=2.3.4`; a partial upper end `1.2.3 - 2.3` is `>=1.2.3 <2.4.0`. The hyphen has spaces around it, and is the only thing in its set.
- Order follows semver.org: numeric identifiers compare as numbers and rank below text; text compares by ASCII; fewer identifiers rank lower if all others are equal; a prerelease ranks below its release.
- Every `<` bound that an expansion above adds (`<1.3.0`, `<2.0.0`, …) also excludes prereleases of that bound, for example `2.0.0-rc.1` does not satisfy `^1.2.3`.
- A version **with** a prerelease only matches a set if a comparator the user wrote in that set has a prerelease **and** the same major, minor and patch. So `>1.2.3-alpha.3` matches `1.2.3-alpha.7` and `3.4.5`, but not `3.4.5-alpha.9`.
- Numeric parts have no leading zeros: `01.2.3` is invalid.
