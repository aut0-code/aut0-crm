import * as React from "react";
import { useCallback, useEffect } from "react";
import type { ToasterProps } from "sonner";
import { Toaster, toast } from "sonner";
import { useTheme } from "@/components/admin/use-theme";
import { Toast } from "@/components/atomic-crm/misc/redesign";
import {
  CloseNotificationContext,
  useNotificationContext,
  useTakeUndoableMutation,
  useTranslate,
} from "ra-core";

/**
 * Displays notifications triggered with the useNotify hook.
 *
 * Supports different notification types (info, success, warning, error) and undoable mutations.
 * Automatically adapts to the current theme (light/dark).
 *
 * @see {@link https://marmelab.com/shadcn-admin-kit/docs/notification Notification documentation}
 * @see {@link https://marmelab.com/ra-core/usenotify/ useNotify hook}
 *
 * @example
 * // Trigger a notification
 * import { useNotify } from 'ra-core';
 *
 * const NotifyButton = () => {
 *   const notify = useNotify();
 *   const handleClick = () => {
 *     notify('Comment approved', { type: 'success' });
 *   };
 *   return <button onClick={handleClick}>Notify</button>;
 * };
 */
export const Notification = (props: ToasterProps) => {
  const translate = useTranslate();
  const { notifications, takeNotification } = useNotificationContext();
  const takeMutation = useTakeUndoableMutation();
  const { theme } = useTheme();

  useEffect(() => {
    if (notifications.length) {
      const notification = takeNotification();
      if (notification) {
        const { message, type = "info", notificationOptions } = notification;
        const { messageArgs, undoable, autoHideDuration } =
          notificationOptions || {};

        const beforeunload = (e: BeforeUnloadEvent) => {
          e.preventDefault();
          const confirmationMessage = "";
          e.returnValue = confirmationMessage;
          return confirmationMessage;
        };

        if (undoable) {
          window.addEventListener("beforeunload", beforeunload);
        }

        const mutation = takeMutation();

        // Sonner also reports a dismissal after an undo, which must not save.
        let isSettled = false;
        const settle = (isUndo: boolean) => {
          if (!undoable || isSettled) return;
          isSettled = true;
          mutation?.({ isUndo });
          window.removeEventListener("beforeunload", beforeunload);
        };
        const handleExited = () => settle(false);

        const finalMessage = message
          ? typeof message === "string"
            ? translate(message, messageArgs)
            : React.isValidElement(message)
              ? message
              : undefined
          : undefined;

        const duration =
          autoHideDuration === null ? Infinity : autoHideDuration;

        toast.custom(
          (id) => (
            <Toast
              type={type}
              message={finalMessage}
              action={
                undoable
                  ? {
                      label: translate("ra.action.undo"),
                      onClick: () => {
                        settle(true);
                        toast.dismiss(id);
                      },
                    }
                  : undefined
              }
              onClose={() => {
                handleExited();
                toast.dismiss(id);
              }}
              closeLabel="Close toast"
            />
          ),
          {
            duration,
            // Above 600px, sonner sizes only the toasts it styles itself.
            className:
              "w-full data-[expanded=false]:data-[front=false]:overflow-hidden",
            onDismiss: handleExited,
            onAutoClose: handleExited,
          },
        );
      }
    }
  }, [notifications, takeMutation, takeNotification, translate]);

  const handleRequestClose = useCallback(() => {
    // Dismiss all toasts
    toast.dismiss();
  }, []);

  return (
    <CloseNotificationContext.Provider value={handleRequestClose}>
      <Toaster
        richColors
        theme={theme}
        closeButton
        position="bottom-center"
        style={{ fontFamily: "var(--font-sans)" }}
        {...props}
      />
    </CloseNotificationContext.Provider>
  );
};
