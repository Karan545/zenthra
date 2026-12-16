export function requireWalletConnectProjectId(value: string | undefined): string {
  const projectId = value?.trim();
  if (!projectId || !/^[0-9a-f]{32}$/i.test(projectId) || /^0+$/.test(projectId)) {
    throw new Error("Set NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID to Zenthra’s Reown project ID before building.");
  }
  return projectId;
}
