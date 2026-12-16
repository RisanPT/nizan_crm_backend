// The CRM Head may DOWNLOAD the fleet and inventory reports (owner, 2026-12-14) — read only: the fleet Km Report (trips and expenses)
// and the products, purchases, kits and kit history behind the inventory Stock and Kit Assigned reports. Never a write, and no fleet
// or inventory screens in the app. Admin already reads all of them.
import { isCrmHead } from './crmAccess.js';

/// May [user] read the fleet and inventory report data (on top of the fleet / inventory roles)?
export const readsOpsReports = (user) => isCrmHead(user);
