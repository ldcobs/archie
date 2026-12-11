import inventory from './software-inventory.json';

// The product version this server runs. Server code only: the file it reads
// also holds the package list, which is served through a signed-in route and
// must never reach a script file that is sent to the browser.
export const PRODUCT_VERSION: string = inventory.version;
