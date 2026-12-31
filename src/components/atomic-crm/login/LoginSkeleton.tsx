import { Layout } from "@/components/supabase/layout";
import { Skeleton } from "@/components/ui/skeleton";

export const LoginSkeleton = () => (
  <Layout>
    <Skeleton className="h-10 w-3/5" />
    <Skeleton className="h-11 w-full" />
    <Skeleton className="h-11 w-full" />
    <Skeleton className="h-11 w-full" />
  </Layout>
);
