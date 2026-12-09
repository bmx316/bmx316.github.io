// Minnesota mountain bike trail systems.
// `c` is an approximate centre of each system and `r` the search radius in km.
// The app downloads every MTB-tagged trail from OpenStreetMap inside that
// circle's bounding box, so the centre only has to be close, not exact.
// To add a system: copy a line, set a unique id, name, town, centre and radius.
window.MN_TRAILS = [
  // ── Twin Cities metro ───────────────────────────────────────────────
  { id: 'lebanon-hills',   region: 'Twin Cities', name: 'Lebanon Hills',              town: 'Eagan',               c: [44.7790, -93.1900], r: 2.5 },
  { id: 'theo-wirth',      region: 'Twin Cities', name: 'Theodore Wirth Park',        town: 'Minneapolis',         c: [44.9900, -93.3250], r: 2.0 },
  { id: 'murphy-hanrehan', region: 'Twin Cities', name: 'Murphy-Hanrehan',            town: 'Savage',              c: [44.7200, -93.3450], r: 3.0 },
  { id: 'elm-creek',       region: 'Twin Cities', name: 'Elm Creek',                  town: 'Maple Grove',         c: [45.1640, -93.4300], r: 3.0 },
  { id: 'carver-lake',     region: 'Twin Cities', name: 'Carver Lake Park',           town: 'Woodbury',            c: [44.9030, -92.9770], r: 1.5 },
  { id: 'salem-hills',     region: 'Twin Cities', name: 'Salem Hills',                town: 'Inver Grove Heights', c: [44.8480, -93.0730], r: 2.5 },
  { id: 'cg-ravine',       region: 'Twin Cities', name: 'Cottage Grove Ravine',       town: 'Cottage Grove',       c: [44.8000, -92.9200], r: 2.0 },
  { id: 'battle-creek',    region: 'Twin Cities', name: 'Battle Creek',               town: 'Maplewood',           c: [44.9400, -93.0050], r: 2.0 },
  { id: 'lake-rebecca',    region: 'Twin Cities', name: 'Lake Rebecca',               town: 'Rockford',            c: [45.0700, -93.7500], r: 2.5 },
  { id: 'sunfish-lake',    region: 'Twin Cities', name: 'Sunfish Lake Park',          town: 'Lake Elmo',           c: [44.9930, -92.8850], r: 1.5 },
  { id: 'river-bottoms',   region: 'Twin Cities', name: 'Minnesota River Bottoms',    town: 'Bloomington',         c: [44.8200, -93.2700], r: 4.0 },
  { id: 'buck-hill',       region: 'Twin Cities', name: 'Buck Hill',                  town: 'Burnsville',          c: [44.7240, -93.2860], r: 1.5 },
  { id: 'terrace-oaks',    region: 'Twin Cities', name: 'Terrace Oaks',               town: 'Burnsville',          c: [44.7530, -93.2580], r: 2.0 },
  { id: 'bertram',         region: 'Twin Cities', name: 'Bertram Chain of Lakes',     town: 'Monticello',          c: [45.2850, -93.8400], r: 2.5 },

  // ── Duluth & North Shore ────────────────────────────────────────────
  { id: 'lester-amity',    region: 'Duluth & North', name: 'Lester-Amity',            town: 'Duluth',              c: [46.8500, -92.0200], r: 2.5 },
  { id: 'hartley',         region: 'Duluth & North', name: 'Hartley Park',            town: 'Duluth',              c: [46.8350, -92.0850], r: 1.5 },
  { id: 'piedmont',        region: 'Duluth & North', name: 'Piedmont & Brewer',       town: 'Duluth',              c: [46.7800, -92.1500], r: 2.0 },
  { id: 'spirit-mtn',      region: 'Duluth & North', name: 'Spirit Mountain',         town: 'Duluth',              c: [46.7180, -92.2200], r: 2.5 },
  { id: 'mission-creek',   region: 'Duluth & North', name: 'Mission Creek',           town: 'Duluth',              c: [46.6650, -92.2650], r: 3.0 },
  { id: 'lutsen',          region: 'Duluth & North', name: 'Lutsen Mountains',        town: 'Lutsen',              c: [47.6620, -90.7180], r: 3.0 },

  // ── Central & Northwest ─────────────────────────────────────────────
  { id: 'cuyuna',          region: 'Central & Northwest', name: 'Cuyuna Lakes',       town: 'Crosby / Ironton',    c: [46.4900, -93.9800], r: 5.0 },
  { id: 'detroit-mtn',     region: 'Central & Northwest', name: 'Detroit Mountain',   town: 'Detroit Lakes',       c: [46.8000, -95.7950], r: 3.0 },

  // ── Southern Minnesota ──────────────────────────────────────────────
  { id: 'mount-kato',      region: 'Southern', name: 'Mount Kato',                    town: 'Mankato',             c: [44.1250, -94.0000], r: 2.0 },
  { id: 'seven-mile',      region: 'Southern', name: 'Seven Mile Creek',              town: 'St. Peter',           c: [44.2550, -94.0100], r: 2.5 },
  { id: 'red-wing',        region: 'Southern', name: 'Red Wing Trails',               town: 'Red Wing',            c: [44.5600, -92.5350], r: 3.0 },
  { id: 'gamehaven',       region: 'Southern', name: 'Gamehaven',                     town: 'Rochester',           c: [43.9850, -92.4650], r: 2.5 },
  { id: 'quarry-hill',     region: 'Southern', name: 'Quarry Hill',                   town: 'Rochester',           c: [44.0300, -92.4300], r: 1.5 },
  { id: 'winona',          region: 'Southern', name: 'Holzinger & Winona Bluffs',     town: 'Winona',              c: [44.0350, -91.6550], r: 3.0 },
];
