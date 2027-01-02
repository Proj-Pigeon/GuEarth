# Sea-level rise land mask data

The sea-level rise thematic layer (`src/renderer/src/thematic/seaLevelRise.ts`) judges
land vs. water cells through a four-level chain:

1. Yangtze estuary coastline mask (`resources/geo/yangtze-coastline.geojson`)
2. GSHHG East Asia land mask (`resources/geo/gshhg-land-eastasia.geojson`)
3. Province boundary mask (bundled)
4. Terrain height threshold (`FALLBACK_LAND_HEIGHT`)

This document explains how to regenerate the two data products when the upstream
sources change. Both build scripts validate their output against known land/water
check points and refuse to write the file when any check fails.

## `resources/geo/yangtze-coastline.geojson`

Built by `scripts/build-yangtze-coastline.mjs`:

```
node scripts/build-yangtze-coastline.mjs <overpass-coastline.json> <overpass-island-relations.json>
```

It keeps the mainland coastline as one open polyline chain plus the closed rings of
three estuary islands (Chongming, Changxing, Hengsha), and judges a point with an
odd-even ray count. GSHHG closes the whole Yangtze estuary as land, so only the OSM
coastline can separate the inner channels (South/North/South-of-South branches) from
the islands.

### Input 1: coastline ways

Query Overpass API (`https://overpass-api.de/api/interpreter`) with:

```
[out:json][timeout:180];
way["natural"="coastline"](30.6,119.9,32.1,122.8);
out geom;
```

Save the JSON response as the first argument.

### Input 2: island relations

The estuary islands are `place=island` relations whose member ways must be fetched
explicitly:

```
[out:json][timeout:180];
rel["place"="island"]["name"~"^(崇明岛|长兴岛|横沙岛)$"](30.5,119.9,32.2,122.5);
out geom;
```

Save the JSON response as the second argument. The script assembles closed rings
from `outer` member ways and keeps all three rings. Small closed loops found among
the coastline ways (quay/reclamation artefacts) are dropped; closed rings do not
change odd-even parity inside the judgement bbox.

The judgement bbox (`YANGTZE_BBOX` in `seaLevelRise.ts`, `BBOX` in the script) spans
121.0–122.3 °E, 30.7–31.95 °N. The west edge (121.0) joins the GSHHG mask at the
Jiangyin–Xuliujing reach where GSHHG draws both banks correctly.

### Known limitations

- The reach of the North Channel (北港) east of ~121.75 °E is narrower than the
  0.1° main-cell grid: Chongming's eastern reclamation extends to ~31.44 °N and
  Hengsha's ring to its south, so some channel water may render as land at the
  main grid. The 3×3 boundary-band subgrid refinement mitigates this at render
  and statistics level.
- Jiuduansha shoal is not represented by an island ring; it stays water.

## `resources/geo/gshhg-land-eastasia.geojson`

Built by `scripts/build-gshhg-land.mjs`:

```
node scripts/build-gshhg-land.mjs <GSHHG_shorelines_{i|h}_L1.shp>
```

Source download: GSHHG 2.3.7 shapefiles from
`https://www.ngdc.noaa.gov/mgg/shorelines/data/gshhg/latest/` (Wessel & Smith,
1996). Land polygons are level-1 (`L1`); use the intermediate (`i`) or high (`h`)
resolution file. The script reads the binary shapefile directly, clips polygons to
110.7–124.2 °E / 19.9–41.4 °N (all five coastal zones plus margin), decimates
vertices with Douglas–Peucker (≈550 m tolerance), and emits one WGS84 polygon per
ring. Coordinates are raw WGS84 — no GCJ-02 conversion.

The shapefile licence is LGPL; the text ships at `resources/licenses/LGPL-3.0.txt`
and is referenced from `THIRD-PARTY-NOTICES.md`. OSM-derived data is licensed under
ODbL 1.0 (`resources/licenses/ODbL-1.0.txt`).
