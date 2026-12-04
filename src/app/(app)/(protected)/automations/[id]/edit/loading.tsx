import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

/** Skeleton shaped like the rule form (shared by /new and /[id]/edit). */
export default function Loading() {
  return (
    <div
      className="mx-auto w-full max-w-2xl space-y-6"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">Loading the rule form...</span>
      <Skeleton className="h-7 w-40" />
      <Card>
        <CardContent className="space-y-5">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-52 w-full" />
          <Skeleton className="h-10 w-40" />
        </CardContent>
      </Card>
    </div>
  );
}
