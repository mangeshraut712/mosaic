import { notFound } from "next/navigation";

export default async function Page({ params }) {
  const { route } = await params;
  if (route.join("/") !== "exists") {
    await new Promise((resolve) => setTimeout(resolve, 10));
    notFound();
  }
  return <main>EXISTS_MARKER</main>;
}
