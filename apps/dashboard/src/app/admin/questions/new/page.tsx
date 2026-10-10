"use client";

import { useRouter } from "next/navigation";
import { QuestionForm } from "../../../../ui/QuestionForm";
import { api } from "../../../../lib/api";

export default function NewQuestion() {
  const router = useRouter();
  return (
    <QuestionForm
      title="New question"
      onSave={async (body) => {
        const r = (await api.admin.createQuestion(body)) as { id?: string; questionId?: string };
        const id = r.id ?? r.questionId;
        if (id) router.replace(`/admin/questions/${id}`);
      }}
    />
  );
}
