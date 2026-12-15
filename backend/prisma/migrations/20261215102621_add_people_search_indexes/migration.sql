/*
  Warnings:

  - A unique constraint covering the columns `[requester_id,receiver_id]` on the table `connections` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateIndex
CREATE UNIQUE INDEX "connections_requester_id_receiver_id_key" ON "connections"("requester_id", "receiver_id");

-- CreateIndex
CREATE INDEX "users_created_at_idx" ON "users"("created_at");
