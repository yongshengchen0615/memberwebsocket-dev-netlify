// Single server-owned TEST device for relay and root destination approval.
export const MOBILERUN_TEST_DEVICE_ID="aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2";
export function validRelayDestination(name) {
  return typeof name==='string' && name.length>0 && name.length<=120 &&
    name===name.trim() && !/[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/u.test(name);
}
