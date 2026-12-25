// Runs the hosted version on Vercel. Needs ALLWALLETS_SECRET; ALLWALLETS_URL is only needed for a custom domain.
import { hosted } from "../dist/hosted.js";

export default hosted({
  secret: process.env.ALLWALLETS_SECRET ?? "",
  url: process.env.ALLWALLETS_URL ?? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`,
});
