/* Rida: crime types, groups, reporting rules and model defaults. */
(function () {
  "use strict";

  // Crime groups drive the model; each group has its own repeat-pattern settings.
  // alpha = average number of follow-on incidents one incident triggers nearby
  // (the "branching ratio" of a self-exciting model; it must stay below 1).
  const GROUPS = {
    harassment: { label: "Harassment and unsafe spots", severity: 3, alpha: 0.3, color: "#B4529A" },
    street: { label: "Street crime", severity: 5, alpha: 0.25, color: "#C2413B" },
    violent: { label: "Violent crime (police data only)", severity: 10, alpha: 0.1, color: "#6E1F2A" }
  };

  // tauDays = half-life of the extra risk after an incident.
  // sigmaM  = how far that extra risk spreads.
  const TYPES = {
    harassment: { label: "Harassment / eve-teasing", group: "harassment", tauDays: 14, sigmaM: 250 },
    stalking: { label: "Stalking or being followed", group: "harassment", tauDays: 14, sigmaM: 250 },
    groping: { label: "Groping", group: "harassment", tauDays: 10, sigmaM: 200 },
    unsafe_spot: { label: "Unsafe spot (dark, deserted)", group: "harassment", tauDays: 30, sigmaM: 150 },
    snatching: { label: "Chain or phone snatching", group: "street", tauDays: 7, sigmaM: 300 },
    robbery: { label: "Robbery or mugging", group: "street", tauDays: 7, sigmaM: 300 },
    assault: { label: "Assault", group: "street", tauDays: 7, sigmaM: 250 },
    vehicle_theft: { label: "Vehicle theft", group: "street", tauDays: 14, sigmaM: 400 },
    theft: { label: "Other theft", group: "street", tauDays: 10, sigmaM: 300 },
    kidnapping: { label: "Kidnapping", group: "violent", tauDays: 14, sigmaM: 400 },
    murder: { label: "Murder", group: "violent", tauDays: 21, sigmaM: 500 }
  };

  // Who may report what from the app.
  const REPORTABLE = {
    woman: ["harassment", "stalking", "groping", "unsafe_spot", "snatching", "robbery", "assault", "vehicle_theft", "theft"],
    man: ["snatching", "robbery", "assault", "vehicle_theft", "theft"]
  };

  // How much each kind of record is trusted (q in the model).
  const CREDIBILITY = {
    fir: 1.0,
    call112: 0.8,
    import: 0.8,
    app_corroborated: 0.7,
    app_single: 0.5,
    withdrawn: 0
  };

  const SOURCES = {
    fir: "FIR (CCTNS)",
    call112: "Dial 112",
    import: "Imported file",
    app: "Rida report"
  };

  // Method tags used to link incidents into a series. Built from the
  // structured answers in the report form; never free text.
  const MO = {
    "bike-pair": "Two people on a two-wheeler",
    "auto-follow": "Followed by an auto or e-rickshaw",
    "car-follow": "Followed by a car",
    "crowd-groping": "In a crowd",
    "knife-point": "Weapon shown",
    "lone-walker": "Targeted while walking alone"
  };

  // Environment factors (risk terrain). In this test build every cell gets
  // SYNTHETIC values derived from its id. The pilot replaces them with real
  // layers (streetlights, liquor shops, transit exits, CCTV, police posts).
  const ENV_BETA = { dark: 0.5, liquor: 0.25, transit: 0.15, cctv: -0.2, policePost: -0.3 };

  const SHIFTS = [
    { id: "night", label: "Night (00:00–06:00)", hours: [0, 1, 2, 3, 4, 5] },
    { id: "morning", label: "Morning (06:00–12:00)", hours: [6, 7, 8, 9, 10, 11] },
    { id: "afternoon", label: "Afternoon (12:00–18:00)", hours: [12, 13, 14, 15, 16, 17] },
    { id: "evening", label: "Evening (18:00–24:00)", hours: [18, 19, 20, 21, 22, 23] }
  ];

  // The study area: Bengaluru city inside the BBMP limits (the 243 wards of
  // the 2022 delimitation, merged into one outline and simplified to about
  // 300 m). Ward boundaries: Spatial Data of Municipalities, DataMeet
  // (https://projects.datameet.org/Municipal_Spatial_Data/), CC BY 4.0.
  // Bengaluru City Police covers this area.
  const CITY = { name: "Bengaluru", area: "Bengaluru city (BBMP limits)", police: "Bengaluru City Police" };
  const STUDY_OUTLINE = [
    [12.9066, 77.4601], [12.907, 77.4665], [12.9266, 77.4734], [12.9277, 77.481],
    [12.9363, 77.4841], [12.9403, 77.4733], [12.9757, 77.4748], [12.9867, 77.4684],
    [13.0026, 77.4753], [13.0315, 77.4769], [13.0407, 77.4824], [13.0487, 77.4801],
    [13.0454, 77.491], [13.0721, 77.4929], [13.078, 77.5072], [13.0745, 77.5179],
    [13.0813, 77.5233], [13.0931, 77.5238], [13.09, 77.5403], [13.1013, 77.5442],
    [13.1009, 77.5571], [13.1415, 77.5743], [13.1426, 77.5799], [13.1331, 77.5851],
    [13.1333, 77.6105], [13.1261, 77.6304], [13.1134, 77.6386], [13.1064, 77.6372],
    [13.1047, 77.6503], [13.0873, 77.6429], [13.0748, 77.6512], [13.0484, 77.6475],
    [13.0471, 77.6561], [13.0746, 77.6565], [13.0659, 77.667], [13.0507, 77.6645],
    [13.0501, 77.684], [13.0229, 77.684], [13.0254, 77.7093], [13.0341, 77.7214],
    [13.0198, 77.7301], [13.0107, 77.7286], [13.007, 77.7464], [13.0127, 77.7479],
    [13.0029, 77.7683], [13.015, 77.7715], [13.0134, 77.7744], [12.9806, 77.7749],
    [12.967, 77.7842], [12.9659, 77.7722], [12.9593, 77.7647], [12.9288, 77.7646],
    [12.9253, 77.7524], [12.9136, 77.7447], [12.9143, 77.728], [12.9066, 77.7263],
    [12.908, 77.7086], [12.902, 77.7069], [12.9063, 77.6873], [12.8933, 77.674],
    [12.8683, 77.6729], [12.8521, 77.6501], [12.8512, 77.6431], [12.8649, 77.6393],
    [12.8569, 77.6291], [12.8574, 77.617], [12.8461, 77.6092], [12.8489, 77.5956],
    [12.8346, 77.5915], [12.8335, 77.587], [12.839, 77.5622], [12.8479, 77.5545],
    [12.8399, 77.5235], [12.8612, 77.5184], [12.8708, 77.5225], [12.8681, 77.5116],
    [12.8769, 77.5046], [12.8716, 77.4847], [12.88, 77.4748], [12.8895, 77.4819],
    [12.8983, 77.4736], [12.8883, 77.4685]
  ];

  // Well-known places, used to describe where a spot is ("near Majestic").
  // Positions are approximate and only used for naming.
  const LANDMARKS = [
    { name: "Majestic", lat: 12.9775, lng: 77.572, major: true },
    { name: "MG Road", lat: 12.9755, lng: 77.607, major: true },
    { name: "Indiranagar", lat: 12.9784, lng: 77.6408, major: true },
    { name: "Koramangala", lat: 12.9352, lng: 77.6245, major: true },
    { name: "HSR Layout", lat: 12.9116, lng: 77.6474, major: true },
    { name: "Jayanagar", lat: 12.9299, lng: 77.583, major: true },
    { name: "Malleshwaram", lat: 13.003, lng: 77.57, major: true },
    { name: "Rajajinagar", lat: 12.9916, lng: 77.552, major: true },
    { name: "Whitefield", lat: 12.9698, lng: 77.75, major: true },
    { name: "Marathahalli", lat: 12.9569, lng: 77.7011, major: true },
    { name: "Hebbal", lat: 13.0358, lng: 77.597, major: true },
    { name: "Yeshwanthpur", lat: 13.0285, lng: 77.54, major: true },
    { name: "KR Puram", lat: 13.008, lng: 77.696, major: true },
    { name: "Silk Board", lat: 12.9174, lng: 77.6229, major: true },
    { name: "Banashankari", lat: 12.916, lng: 77.573, major: true },
    { name: "JP Nagar", lat: 12.9063, lng: 77.5857, major: true },
    { name: "BTM Layout", lat: 12.9166, lng: 77.6101, major: true },
    { name: "Shivajinagar", lat: 12.9857, lng: 77.6057, major: true },
    { name: "KR Market", lat: 12.9644, lng: 77.5776, major: true },
    { name: "Yelahanka", lat: 13.1007, lng: 77.5963, major: true },
    { name: "Bellandur", lat: 12.9304, lng: 77.6784, major: true },
    { name: "Basavanagudi", lat: 12.9422, lng: 77.574, major: true },
    { name: "Peenya", lat: 13.0285, lng: 77.5197, major: true },
    { name: "Commercial Street", lat: 12.9826, lng: 77.6085 },
    { name: "Brigade Road", lat: 12.9719, lng: 77.607 },
    { name: "Cubbon Park", lat: 12.9763, lng: 77.5929 },
    { name: "Vijayanagar", lat: 12.9717, lng: 77.537 },
    { name: "Banaswadi", lat: 13.0126, lng: 77.651 },
    { name: "Ulsoor", lat: 12.981, lng: 77.627 },
    { name: "Domlur", lat: 12.961, lng: 77.6387 },
    { name: "Bommanahalli", lat: 12.9082, lng: 77.624 },
    { name: "Kengeri", lat: 12.917, lng: 77.483 },
    { name: "Hennur", lat: 13.0394, lng: 77.642 },
    { name: "RT Nagar", lat: 13.021, lng: 77.595 },
    { name: "Sadashivanagar", lat: 13.0068, lng: 77.578 },
    { name: "Frazer Town", lat: 12.9985, lng: 77.614 },
    { name: "Richmond Town", lat: 12.964, lng: 77.599 },
    { name: "Lalbagh", lat: 12.9507, lng: 77.5848 },
    { name: "Mekhri Circle", lat: 13.014, lng: 77.58 },
    { name: "Nagawara", lat: 13.045, lng: 77.62 },
    { name: "Kalyan Nagar", lat: 13.024, lng: 77.64 },
    { name: "Jalahalli", lat: 13.048, lng: 77.535 },
    { name: "Nayandahalli", lat: 12.943, lng: 77.525 },
    { name: "Rajarajeshwari Nagar", lat: 12.925, lng: 77.519 },
    { name: "Wilson Garden", lat: 12.9484, lng: 77.5967 },
    { name: "Shanthinagar", lat: 12.9578, lng: 77.5985 },
    { name: "Vasanth Nagar", lat: 12.989, lng: 77.592 },
    { name: "Mathikere", lat: 13.033, lng: 77.557 },
    { name: "Kammanahalli", lat: 13.016, lng: 77.64 },
    { name: "HBR Layout", lat: 13.033, lng: 77.62 },
    { name: "Arekere", lat: 12.889, lng: 77.597 },
    { name: "Madiwala", lat: 12.922, lng: 77.618 },
    { name: "Cox Town", lat: 12.99, lng: 77.62 },
    { name: "Hoodi", lat: 12.991, lng: 77.716 },
    { name: "Mahadevapura", lat: 12.9874, lng: 77.6842 },
    { name: "Varthur", lat: 12.9332, lng: 77.7387 },
    { name: "CV Raman Nagar", lat: 12.985, lng: 77.664 },
    { name: "Ejipura", lat: 12.944, lng: 77.626 },
    { name: "Kadubeesanahalli", lat: 12.934, lng: 77.699 }
  ];

  const api = { GROUPS, TYPES, REPORTABLE, CREDIBILITY, SOURCES, MO, ENV_BETA, SHIFTS, CITY, STUDY_OUTLINE, LANDMARKS, HOME_OUTLINE: STUDY_OUTLINE };
  const HOME = { city: CITY, outline: STUDY_OUTLINE, landmarks: LANDMARKS };
  // The console can be pointed at another area (see importer.js). The
  // synthetic data always stays in Bengaluru.
  api.useArea = function (a) {
    api.CITY = a.city;
    api.STUDY_OUTLINE = a.outline;
    api.LANDMARKS = a.landmarks;
  };
  api.resetArea = function () {
    api.useArea(HOME);
  };
  window.RidaCatalog = api;
})();
