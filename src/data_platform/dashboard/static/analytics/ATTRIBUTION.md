# Local map and chart assets

- Apache ECharts 5.6.0: https://www.npmjs.com/package/echarts/v/5.6.0
  Apache-2.0 license: `../vendor/LICENSE.echarts`. Served locally without external requests.
- State geometry: us-atlas 3.0.1, `states-10m.json`, derived from US Census Bureau
  cartographic boundaries: https://github.com/topojson/us-atlas/tree/v3.0.1
  Converted from TopoJSON to GeoJSON, rounded to five decimal places, and limited
  to the Lower 48 and DC. ISC license: `LICENSE.us-atlas`.
- Reporting-area names, codes, and types: EIA respondent facet, retrieved 2026-12-07:
  https://api.eia.gov/v2/electricity/rto/region-data/facet/respondent/
  Map coordinates are representative regional label positions, not official
  boundaries or geographic centroids. No authority-to-region membership is inferred.
- Weather markers use the NWS station coordinates stored in the warehouse.
