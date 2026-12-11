import mongoose from 'mongoose';

// THE INDIA POST PINCODE DIRECTORY — reference data, one row per pincode, loaded from the government's open "All India Pincode
// Directory" by scripts/importPincodeDirectory.js. It answers "where is this pincode?" (its post offices, district, state and map
// position) for any pincode in India.
//
// It is NOT our pincode list (models/Pincode.js): that one holds the pincodes we serve and price, each tied to one of OUR districts.
// The lookup reads ours first, then this, then the map (services/pincodeLookup.js).
//   offices     every post office on the pincode (name, type B.O / S.O / H.O, delivery or not, its position when the file has one)
//   area        the main office's name (a delivery office first) — what a person calls the place
//   district, state, circle, division   as India Post names them (districtKey: the district name folded for matching ours)
//   lat, lng    the pincode's centre: the median of its offices' positions inside India, offices more than 50 km from it left out
//   coordsFrom  how many offices the centre was taken from (0 = no position)
//   datasetDate the file's date (or the import day); hash — the row's content, so an unchanged pincode is not rewritten
const officeSchema = new mongoose.Schema(
  {
    name: { type: String, default: '' },
    type: { type: String, default: '' },
    delivery: { type: Boolean, default: false },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
  },
  { _id: false },
);

const pincodeDirectorySchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, match: /^[1-9]\d{5}$/ },
    offices: { type: [officeSchema], default: [] },
    area: { type: String, default: '' },
    district: { type: String, default: '' },
    districtKey: { type: String, default: '' },
    state: { type: String, default: '' },
    circle: { type: String, default: '' },
    division: { type: String, default: '' },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
    coordsFrom: { type: Number, default: 0 },
    datasetDate: { type: Date, default: null },
    hash: { type: String, default: '' },
  },
  { timestamps: true },
);

pincodeDirectorySchema.index({ state: 1, districtKey: 1 });

export default mongoose.model('PincodeDirectory', pincodeDirectorySchema);
