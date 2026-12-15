import { Practice } from "@/components/practice";

export const metadata = { title: "Practice" };

export default async function Page({searchParams}: {searchParams: Promise<{paper?: string}>}) {
  const {paper} = await searchParams;
  return <Practice key={paper} paperId={paper} />;
}
