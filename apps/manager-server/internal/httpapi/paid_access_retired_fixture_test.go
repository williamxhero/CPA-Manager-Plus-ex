package httpapi

// balancePath is the retired paid-ACCESS balance endpoint. Manager no longer
// registers the handler; the path constant stays here only so the Core-gated
// pre-retirement fixtures that still decode the old service types keep
// compiling. They are skipped without a pinned actual-Core artifact, and the
// retirement record forbids treating them as positive acceptance for the
// removed endpoint.
const balancePath = "/usage-service/official-balance"
