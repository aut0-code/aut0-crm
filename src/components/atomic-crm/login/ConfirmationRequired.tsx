import { Layout } from "@/components/supabase/layout";
import { useTranslate } from "ra-core";

export const ConfirmationRequired = () => {
  const translate = useTranslate();

  return (
    <Layout>
      <div className="text-center">
        <h1 className="text-2xl font-bold mb-4">
          {translate("crm.auth.welcome_title", {
            _: "Welcome to aut0 CRM",
          })}
        </h1>
        <p className="text-base mb-4">
          {translate("crm.auth.confirmation_required", {
            _: "Please follow the link we just sent you by email to confirm your account.",
          })}
        </p>
      </div>
    </Layout>
  );
};

ConfirmationRequired.path = "/sign-up/confirm";
