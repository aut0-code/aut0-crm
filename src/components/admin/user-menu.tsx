import { Children, useCallback, useState } from "react";
import {
  Translate,
  useAuthProvider,
  useGetIdentity,
  useLogout,
  UserMenuContext,
} from "ra-core";
import { LogOut } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";

export type UserMenuProps = {
  children?: React.ReactNode;
  /** Replaces the avatar button. It has to show the user's name itself. */
  trigger?: React.ReactElement;
} & Pick<React.ComponentProps<typeof DropdownMenuContent>, "side" | "align">;

/**
 * A user menu component displayed in the top right corner of the admin layout.
 *
 * Provides access to user-related actions such as profile, settings, and logout.
 * Displays the user's avatar and name from the identity provider, and includes a logout option.
 * The name sits beside the avatar on wide screens and inside the menu on narrower ones.
 * Only displays in applications using authentication.
 *
 * @see {@link https://marmelab.com/shadcn-admin-kit/docs/usermenu UserMenu documentation}
 */
export function UserMenu({
  children,
  trigger,
  side,
  align = "end",
}: UserMenuProps) {
  const authProvider = useAuthProvider();
  const { data: identity } = useGetIdentity();
  const logout = useLogout();

  const [open, setOpen] = useState(false);

  const handleClose = useCallback(() => {
    setOpen(false);
  }, []);

  if (!authProvider) return null;

  return (
    <UserMenuContext.Provider value={{ onClose: handleClose }}>
      {!trigger && (
        <span
          className="ml-2 hidden max-w-80 truncate text-sm font-medium xl:block"
          title={identity?.fullName}
        >
          {identity?.fullName}
        </span>
      )}
      <DropdownMenu open={open} onOpenChange={setOpen}>
        {trigger ? (
          <DropdownMenuTrigger render={trigger} />
        ) : (
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                className="relative h-8 w-8 ml-2 rounded-full"
              />
            }
          >
            <Avatar className="h-8 w-8">
              <AvatarImage src={identity?.avatar} role="presentation" />
              <AvatarFallback>{identity?.fullName?.charAt(0)}</AvatarFallback>
            </Avatar>
          </DropdownMenuTrigger>
        )}
        <DropdownMenuContent
          className="w-58"
          side={side}
          align={align}
          data-region="user-menu-opens-above-the-sidebar-card"
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel className={trigger ? "sr-only" : "xl:sr-only"}>
              {identity?.fullName}
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          {children}
          {Children.count(children) > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem
            onClick={() => logout({}, undefined, false)}
            className="cursor-pointer"
          >
            <LogOut />
            <Translate i18nKey="ra.auth.logout">Log out</Translate>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </UserMenuContext.Provider>
  );
}
