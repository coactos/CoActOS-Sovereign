-- Native push (direct APNs/FCM): each chat device's push token carries the
-- platform it is registered for, so the sender can route it. Notification
-- content itself is encrypted at rest in-place (NotificationContentBox), so no
-- column change is needed for that.

ALTER TABLE app.chat_devices ADD COLUMN push_platform text;
