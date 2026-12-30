import { Spark, type SparkProps } from '@spark/animations';
import { Card } from '@spark/ui';

export interface EmptyStateProps {
  spark: Pick<SparkProps, 'energy' | 'emotion'>;
  title: string;
  message: string;
}

export function EmptyState({ spark, title, message }: EmptyStateProps) {
  return (
    <div className="empty">
      <Spark {...spark} size="min(15rem, 68vw)" />
      <Card title={title} className="empty__card">
        <p>{message}</p>
      </Card>
    </div>
  );
}
