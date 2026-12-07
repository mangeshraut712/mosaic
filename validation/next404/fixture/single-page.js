import { notFound } from "next/navigation";

export default async function Page({ params }) {
  const { namespace } = await params;
  if (namespace !== "known") notFound();
  return <main>SINGLE_MARKER</main>;
}
