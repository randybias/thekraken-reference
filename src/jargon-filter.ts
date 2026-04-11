/**
 * Jargon filter for agent output.
 *
 * Replaces common infrastructure/Kubernetes jargon terms with user-friendly
 * alternatives. This catches cases where the agent leaks jargon despite
 * persona instructions.
 *
 * NOTE: The word-boundary regexes guard against partial matches in isolation,
 * but tentacle names that happen to contain jargon substrings (e.g., a
 * tentacle called "postgres-monitor") may still be altered when the name
 * appears in prose. This is a known limitation — avoid naming tentacles after
 * filtered jargon terms or the filter will mangle those names in user-facing
 * output.
 */
export function filterJargon(text: string): string {
  return text
    .replace(/\bnamespace\b/gi, 'enclave')
    .replace(/\bnamespaces\b/gi, 'enclaves')
    .replace(/\bDAG\b/g, 'workflow')
    .replace(/\bthe pod\b/gi, 'the service')
    .replace(/\bpod is\b/gi, 'service is')
    .replace(/\bpod\b/gi, 'service')
    .replace(/\bcontainer image\b/gi, 'system image')
    .replace(/\bcontainer\b/gi, 'service')
    .replace(/\bcron expression\b/gi, 'schedule')
    .replace(/\bgVisor\b/gi, 'secure sandbox')
    .replace(/\brustfs\b/gi, 'file storage')
    .replace(/\bpostgres(ql)?\b/gi, 'database')
    .replace(/\bNATS\b/g, 'messaging service')
    .replace(/\b\d+\/\d+ replicas? ready\b/gi, '')
    .replace(/\breplicas?\b/gi, 'instances')
    .replace(/\bquota preset\b/gi, 'resource tier')
    .replace(/\bwebhook\b/gi, 'system process')
    .replace(/\bConfigMap\b/gi, 'configuration')
    .replace(/\bconfigmap\b/gi, 'configuration')
    .replace(/\bSPIFFE\b/gi, 'security system')
    .replace(/\bCSI driver\b/gi, 'system driver')
    .replace(/`kubectl [^`]+`/g, '_(system command)_')
    .replace(/`tntc [^`]+`/g, '_(system command)_');
}
