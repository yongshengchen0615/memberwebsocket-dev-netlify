export function validRelayDestination(name) {
  return typeof name==='string' && name.length>0 && name.length<=120 &&
    name===name.trim() && !/[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/u.test(name);
}
