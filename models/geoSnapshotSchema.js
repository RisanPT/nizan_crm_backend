import mongoose from 'mongoose';

// WHERE A PLACE IS — the geography of a pincode (and address / map pin) as the server worked it out on save
// (services/geographySnapshot.js). Stored on a booking (its venue), a customer and a lead, so reports, the allocation and maps read one
// answer instead of re-guessing from typed text.
//
// It is a SNAPSHOT for reading: it never decides the booking's pricing district (Booking.districtId), a login's territory or who sees a
// lead (Lead.districtId) — those keep their own fields and rules.
//   pincode      the 6-digit pincode it was worked out from ('' = none)
//   area         the post office / locality (India Post directory; else the map's place name)
//   district, state           the names as the directory (or the map) gives them
//   districtId, regionId      OUR district (and its region) when the place matches one in the geography list
//   districtName, regionName  their names, copied when matched
//   lat, lng     the map position (null = unknown)
//   precision    'pin' (a map link) | 'pincode' (the pincode's centre) | '' (unknown)
//   source       'master' (our pincode list) | 'directory' (India Post) | 'geocode' (the map) | 'map_pin' | ''
//   at           when it was worked out
const geoSnapshotSchema = new mongoose.Schema(
  {
    pincode: { type: String, default: '' },
    area: { type: String, default: '' },
    district: { type: String, default: '' },
    state: { type: String, default: '' },
    districtId: { type: mongoose.Schema.Types.ObjectId, ref: 'District', default: null },
    regionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Region', default: null },
    districtName: { type: String, default: '' },
    regionName: { type: String, default: '' },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
    precision: { type: String, enum: ['pin', 'pincode', ''], default: '' },
    source: { type: String, enum: ['master', 'directory', 'geocode', 'map_pin', ''], default: '' },
    at: { type: Date, default: null },
  },
  { _id: false },
);

export default geoSnapshotSchema;
