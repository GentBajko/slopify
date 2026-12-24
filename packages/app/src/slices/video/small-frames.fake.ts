import { frameSizes } from "./frame-size.js";

// Importing this renders at a sixth of the size on each side. A test that renders for real is
// after the filters, the timing and the files, and full-size frames only make it slower.
for (const size of Object.values(frameSizes)) {
  size.width /= 6;
  size.height /= 6;
}
