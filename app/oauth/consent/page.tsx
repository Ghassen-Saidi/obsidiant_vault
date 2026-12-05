import OAuthConsentPage from "./oauth-consent-page";

export default async function ConsentRoute({ searchParams }: { searchParams: Promise<{ authorization_id?: string }> }) {
  const params = await searchParams;
  return <OAuthConsentPage authorizationId={params.authorization_id || ""} />;
}
