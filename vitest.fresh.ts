import { vi } from "vitest";

// Runs before each test file. Test files share a process and the libraries it has loaded, but
// not Slopify's own modules: some remember things between calls, and what one file left there
// would reach the next.
vi.resetModules();
